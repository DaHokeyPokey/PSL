import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";

import { ToastNotification } from "../../src/components/ToastNotification";
import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;
const appStyles = readFileSync("src/styles/app.css", "utf-8");
const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");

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
    colors: ["R"],
    collectorNumber: "1",
    id: "lightning-bolt-promo-001",
    manaCost: "{R}",
    manaValue: "1",
    name: "Lightning Bolt",
    rarity: "rare",
    setCode: "slp",
    setName: "Secret Lair Promo",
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
  }),
  searchCardFixture({
    colors: [],
    collectorNumber: "221",
    id: "ornithopter-m10-221",
    manaCost: "{0}",
    manaValue: "0",
    name: "Ornithopter",
    rarity: "uncommon",
    setCode: "m10",
    setName: "Magic 2010",
    typeLine: "Artifact Creature - Thopter"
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

type ProfileVaultCardFixture = {
  id: string;
  collectorNumber: string;
  name: string;
  rarity: string;
  manaCost: string;
  manaValue: string;
  setCode: string;
  setName: string;
  typeLine: string;
  imageSrcIncludes?: string;
};

function profileVaultCardFixture(card: SearchCardFixture): ProfileVaultCardFixture {
  return {
    id: card.id,
    collectorNumber: card.collector_number,
    name: card.name,
    rarity: card.rarity,
    manaCost: card.mana_cost,
    manaValue: card.cmc,
    setCode: card.set.code,
    setName: card.set.name,
    typeLine: card.type_line,
    imageSrcIncludes: card.id
  };
}

const PROFILE_VAULT_LIGHTNING_BOLT_CARD = profileVaultCardFixture(BASE_SEARCH_CARDS[0] as SearchCardFixture);
const PROFILE_VAULT_SERRA_ANGEL_CARD = profileVaultCardFixture(BASE_SEARCH_CARDS[2] as SearchCardFixture);

function profileVaultEnvelope({
  card = PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  items,
  personalQuantity = 2,
  seasonFloorQuantity = 1
}: {
  card?: ProfileVaultCardFixture;
  items?: Array<{
    card: ProfileVaultCardFixture;
    personalQuantity: number;
    seasonFloorQuantity: number;
  }>;
  personalQuantity?: number;
  seasonFloorQuantity?: number;
} = {}): unknown {
  const vaultItems = items ?? [{ card, personalQuantity, seasonFloorQuantity }];
  return {
    vault: {
      owner: {
        id: "user-1",
        username: "planeswalker",
        display_name: "Planeswalker"
      },
      items: vaultItems.map((item) => ({
        id: `profile-entry-${item.card.id}`,
        owner_user_id: "user-1",
        card: {
          id: item.card.id,
          name: item.card.name,
          set: {
            id: `set-${item.card.setCode.toLowerCase()}`,
            code: item.card.setCode.toLowerCase(),
            name: item.card.setName,
            released_at: null
          },
          collector_number: item.card.collectorNumber,
          rarity: item.card.rarity,
          mana_cost: item.card.manaCost,
          cmc: item.card.manaValue,
          type_line: item.card.typeLine,
          oracle_text: null,
          image_uris: {
            normal: `https://cards.example.test/${encodeURIComponent(item.card.id)}.jpg`,
            small: `https://cards.example.test/${encodeURIComponent(item.card.id)}-small.jpg`
          }
        },
        personal_quantity: item.personalQuantity,
        season_floor_quantity: item.seasonFloorQuantity,
        total_quantity: item.personalQuantity + item.seasonFloorQuantity,
        updated_at: "2026-06-04T12:00:00Z"
      }))
    }
  };
}

function profileDeckEnvelope({
  cardCount = 0,
  deckId = "deck-1",
  minimumLegalCardCount = 60,
  name = "Deck 1",
  position = 0
}: {
  cardCount?: number;
  deckId?: string;
  minimumLegalCardCount?: number;
  name?: string;
  position?: number;
} = {}): unknown {
  return {
    deck: {
      id: deckId,
      name,
      minimum_legal_card_count: minimumLegalCardCount,
      card_count: cardCount,
      position,
      created_at: "2026-06-05T12:00:00Z",
      updated_at: "2026-06-05T12:00:00Z"
    }
  };
}

function profileDeckListEnvelope(decks: unknown[] = []): unknown {
  return { decks };
}

function profileDeckDetailEnvelope({
  cards = [],
  deckId = "deck-1",
  minimumLegalCardCount = 60,
  name = "Deck 1"
}: {
  cards?: Array<{
    cardId: string;
    collectorNumber: string;
    manaCost: string;
    manaValue: string;
    name: string;
    rarity: string;
    selectedCardId: string;
    setCode: string;
    setName: string;
    typeLine: string;
  }>;
  deckId?: string;
  minimumLegalCardCount?: number;
  name?: string;
} = {}): unknown {
  return {
    deck: {
      id: deckId,
      name,
      minimum_legal_card_count: minimumLegalCardCount,
      card_count: cards.length,
      position: 0,
      created_at: "2026-06-05T12:00:00Z",
      updated_at: "2026-06-05T12:00:00Z",
      has_ownership_warnings: false,
      groups: cards.length
        ? [
            {
              name: cards[0]?.name ?? "Deck card",
              representative_card: {
                id: cards[0]?.cardId ?? "card-1",
                name: cards[0]?.name ?? "Deck card",
                set: {
                  id: `set-${(cards[0]?.setCode ?? "fdn").toLowerCase()}`,
                  code: (cards[0]?.setCode ?? "fdn").toLowerCase(),
                  name: cards[0]?.setName ?? "Foundations",
                  released_at: null
                },
                collector_number: cards[0]?.collectorNumber ?? "001",
                rarity: cards[0]?.rarity ?? "common",
                mana_cost: cards[0]?.manaCost ?? "{1}",
                cmc: Number(cards[0]?.manaValue ?? "1"),
                type_line: cards[0]?.typeLine ?? "Creature",
                oracle_text: null,
                image_uris: {
                  normal: `https://cards.example.test/${encodeURIComponent(cards[0]?.cardId ?? "card-1")}.jpg`,
                  small: `https://cards.example.test/${encodeURIComponent(cards[0]?.cardId ?? "card-1")}-small.jpg`
                }
              },
              total_quantity: cards.length,
              owned_quantity: cards.length,
              uncovered_quantity: 0,
              has_ownership_warning: false,
              selected_cards: cards.map((card) => ({
                selected_card_id: card.selectedCardId,
                is_owned: true,
                has_ownership_warning: false,
                card: {
                  id: card.cardId,
                  name: card.name,
                  set: {
                    id: `set-${card.setCode.toLowerCase()}`,
                    code: card.setCode.toLowerCase(),
                    name: card.setName,
                    released_at: null
                  },
                  collector_number: card.collectorNumber,
                  rarity: card.rarity,
                  mana_cost: card.manaCost,
                  cmc: Number(card.manaValue),
                  type_line: card.typeLine,
                  oracle_text: null,
                  image_uris: {
                    normal: `https://cards.example.test/${encodeURIComponent(card.cardId)}.jpg`,
                    small: `https://cards.example.test/${encodeURIComponent(card.cardId)}-small.jpg`
                  }
                }
              }))
            }
          ]
        : []
    }
  };
}

function vaultRouteFetch() {
  let createdDeckCount = 0;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse({ vault: { owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" }, items: [] } });
    }
    if (url.pathname.endsWith("/profile/me/decks") && init?.method === "POST") {
      createdDeckCount += 1;
      const requestBody = typeof init.body === "string" ? JSON.parse(init.body) : {};
      return jsonResponse(
        profileDeckEnvelope({
          deckId: `deck-${createdDeckCount}`,
          minimumLegalCardCount: Number(requestBody.minimum_legal_card_count ?? 60),
          name: typeof requestBody.name === "string" ? requestBody.name : `Deck ${createdDeckCount}`
        }),
        { status: 201 }
      );
    }
    if (url.pathname.endsWith("/profile/me/decks/deck-1/copy") && init?.method === "POST") {
      return jsonResponse(
        profileDeckEnvelope({
          deckId: "deck-copy-1",
          name: "Deck 1 Copy",
          position: createdDeckCount + 1
        }),
        { status: 201 }
      );
    }
    if (url.pathname.endsWith("/profile/me/decks/deck-1") && init?.method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith("/profile/me/decks")) {
      return jsonResponse(profileDeckListEnvelope());
    }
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
  let createdDeckCount = 0;
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse({ vault: { owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" }, items: [] } });
    }
    if (url.pathname.endsWith("/profile/me/decks") && init?.method === "POST") {
      createdDeckCount += 1;
      const requestBody = typeof init.body === "string" ? JSON.parse(init.body) : {};
      return jsonResponse(
        profileDeckEnvelope({
          deckId: `deck-${createdDeckCount}`,
          minimumLegalCardCount: Number(requestBody.minimum_legal_card_count ?? 60),
          name: typeof requestBody.name === "string" ? requestBody.name : `Deck ${createdDeckCount}`
        }),
        { status: 201 }
      );
    }
    if (url.pathname.endsWith("/profile/me/decks")) {
      return jsonResponse(profileDeckListEnvelope());
    }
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
    filters.colors.length === 0 ||
    filters.colors.some((color) => (color === "C" ? card.colors.length === 0 : card.colors.includes(color)));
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

function renderSeasonVaultRoute(seasonId = "season-1") {
  return render(
    <MemoryRouter initialEntries={[`/seasons/${seasonId}/season-vault-deck-builder`]}>
      <AppRoutes />
    </MemoryRouter>
  );
}

function dragEventInit() {
  if (!vi.isMockFunction(HTMLCanvasElement.prototype.getContext)) {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn()
    } as unknown as CanvasRenderingContext2D);
  }

  return {
    dataTransfer: {
      clearData: vi.fn(),
      dropEffect: "",
      effectAllowed: "",
      getData: vi.fn(),
      setData: vi.fn(),
      setDragImage: vi.fn()
    }
  };
}

type VaultPane = "left" | "right";
type VaultModule = "Card Search" | "Vault" | "Decks";
type TestCardTarget = {
  imageSrcIncludes?: string;
  name: string;
  query?: string;
};
type CardTileFinder = (role: "article", options: { name: string }) => HTMLElement[];

const BASE_LIGHTNING_BOLT_CARD: TestCardTarget = {
  imageSrcIncludes: "lightning-bolt-m10-146",
  name: "Lightning Bolt",
  query: "Lightning"
};
const PROMO_LIGHTNING_BOLT_CARD: TestCardTarget = {
  imageSrcIncludes: "lightning-bolt-promo-001",
  name: "Lightning Bolt",
  query: "Lightning"
};
const ORNITHOPTER_CARD: TestCardTarget = { name: "Ornithopter", query: "Ornithopter" };
const SERRA_ANGEL_CARD: TestCardTarget = { name: "Serra Angel", query: "Serra" };
const COUNTERSPELL_CARD: TestCardTarget = { name: "Counterspell", query: "Counterspell" };
const AVATAR_AANG_CARD: TestCardTarget = {
  imageSrcIncludes: "tla-fixture-001",
  name: "Avatar Aang",
  query: "Avatar Aang"
};

async function openPaneModule(user: ReturnType<typeof userEvent.setup>, pane: VaultPane, moduleName: VaultModule) {
  const trigger = screen.queryByRole("button", { name: new RegExp(`open ${pane} ${moduleName}`, "i") });
  if (trigger) {
    await user.click(trigger);
  }
}

async function openDeckFromHome(user: ReturnType<typeof userEvent.setup>, deckName: string, pane: VaultPane = "right") {
  await openPaneModule(user, pane, "Decks");
  const deckHomeButton = screen.queryByRole("button", { name: "Deck home" });
  if (deckHomeButton && screen.queryByRole("button", { name: `Open ${deckName}` }) === null) {
    await user.click(deckHomeButton);
  }
  await user.click(screen.getByRole("button", { name: `Open ${deckName}` }));
  return screen.getByRole("region", { name: deckName });
}

async function openSourceFromHome(
  user: ReturnType<typeof userEvent.setup>,
  sourceName: "Card Search" | "Vault",
  pane: VaultPane = "left"
) {
  await openPaneModule(user, pane, sourceName);
  return screen.getByRole("region", { name: sourceName });
}

function paneContent(panel: HTMLElement): HTMLElement {
  return panel.parentElement as HTMLElement;
}

function paneHeading(container: HTMLElement, label: string) {
  const matchingHeading = [
    ...container.querySelectorAll(".psl-vault-pane-heading-label, .psl-deck-builder-heading-label, .psl-vault-result-heading")
  ].find(
    (element) => element.textContent?.trim() === label
  );
  if (!matchingHeading) {
    throw new Error(`Unable to find pane heading ${label}.`);
  }

  return matchingHeading as HTMLElement;
}

function queryPaneHeading(container: HTMLElement, label: string) {
  const matchingHeading = [
    ...container.querySelectorAll(".psl-vault-pane-heading-label, .psl-deck-builder-heading-label, .psl-vault-result-heading")
  ].find(
    (element) => element.textContent?.trim() === label
  );
  return (matchingHeading as HTMLElement | undefined) ?? null;
}

async function submitPaneSearch(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) {
  await user.click(within(paneContent(panel)).getByRole("button", { name: "Search" }));
}

function resolveNamedCardTile(panel: HTMLElement, card: TestCardTarget, findAll: CardTileFinder) {
  const tiles = findAll("article", { name: card.name }) as HTMLElement[];
  if (!card.imageSrcIncludes) {
    return tiles[0];
  }

  const expectedImageSrc = card.imageSrcIncludes;
  const matchingTile = tiles.find((tile) =>
    within(tile).getByRole("img", { name: card.name }).getAttribute("src")?.includes(expectedImageSrc)
  );
  if (!matchingTile) {
    throw new Error(`Unable to find ${card.name} tile with image ${expectedImageSrc}.`);
  }

  return matchingTile;
}

async function findNamedCardTile(panel: HTMLElement, card: TestCardTarget) {
  await within(panel).findAllByRole("article", { name: card.name });
  return resolveNamedCardTile(panel, card, within(panel).getAllByRole);
}

function getNamedCardTile(panel: HTMLElement, card: TestCardTarget) {
  return resolveNamedCardTile(panel, card, within(panel).getAllByRole);
}

async function searchPaneCards(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement, query = "") {
  const searchInput = within(paneContent(panel)).getByLabelText("Card search") as HTMLInputElement;
  await user.clear(searchInput);
  if (query.length > 0) {
    await user.type(searchInput, query);
  }
  await submitPaneSearch(user, panel);
}

function dragSelectedTileToTarget(tile: HTMLElement, target: HTMLElement) {
  const drag = dragEventInit();
  fireEvent.dragStart(tile, drag);
  fireEvent.dragEnter(target, drag);
  fireEvent.dragOver(target, drag);
  fireEvent.drop(target, drag);
  fireEvent.dragEnd(tile, drag);
}

async function addSearchCardToVault(
  user: ReturnType<typeof userEvent.setup>,
  searchPanel: HTMLElement,
  vaultPanel: HTMLElement,
  card: TestCardTarget,
  copies = 1
) {
  for (let index = 0; index < copies; index += 1) {
    await searchPaneCards(user, searchPanel, card.query ?? "");
    const tile = await findNamedCardTile(searchPanel, card);
    await user.click(within(tile).getByRole("checkbox", { name: `Select ${card.name}` }));
    dragSelectedTileToTarget(tile, vaultPanel);
    await waitFor(() => {
      expect(within(vaultPanel).getByRole("article", { name: card.name })).toBeTruthy();
    });
    await waitFor(() => {
      const refreshedTile = getNamedCardTile(searchPanel, card);
      expect(
        (within(refreshedTile).getByRole("checkbox", { name: `Select ${card.name}` }) as HTMLInputElement).checked
      ).toBe(false);
    });
  }
}

async function addSearchCardToDeck(
  user: ReturnType<typeof userEvent.setup>,
  searchPanel: HTMLElement,
  deckPanel: HTMLElement,
  card: TestCardTarget,
  copies = 1
) {
  for (let index = 0; index < copies; index += 1) {
    await searchPaneCards(user, searchPanel, card.query ?? "");
    const tile = await findNamedCardTile(searchPanel, card);
    await user.click(within(tile).getByRole("checkbox", { name: `Select ${card.name}` }));
    dragSelectedTileToTarget(tile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: card.name })).toBeTruthy();
    });
    await waitFor(() => {
      const refreshedTile = getNamedCardTile(searchPanel, card);
      expect(
        (within(refreshedTile).getByRole("checkbox", { name: `Select ${card.name}` }) as HTMLInputElement).checked
      ).toBe(false);
    });
  }
}

async function addVaultCardToDeck(
  user: ReturnType<typeof userEvent.setup>,
  vaultPanel: HTMLElement,
  deckPanel: HTMLElement,
  card: TestCardTarget,
  copies = 1
) {
  for (let index = 0; index < copies; index += 1) {
    await searchPaneCards(user, vaultPanel, card.query ?? "");
    const tile = await findNamedCardTile(vaultPanel, card);
    await user.click(within(tile).getByRole("checkbox", { name: `Select ${card.name}` }));
    dragSelectedTileToTarget(tile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: card.name })).toBeTruthy();
    });
    await waitFor(() => {
      const refreshedTile = getNamedCardTile(vaultPanel, card);
      expect(
        (within(refreshedTile).getByRole("checkbox", { name: `Select ${card.name}` }) as HTMLInputElement).checked
      ).toBe(false);
    });
  }
}

async function createDeckFromHome(
  user: ReturnType<typeof userEvent.setup>,
  deckName: string,
  pane: VaultPane = "right",
  deckSize = "60"
) {
  await openPaneModule(user, pane, "Decks");
  await user.click(screen.getByRole("button", { name: "Create deck" }));
  await user.type(screen.getByLabelText("Deck name"), deckName);
  await user.selectOptions(screen.getByLabelText("Deck size"), deckSize);
  await user.click(screen.getByRole("button", { name: "Save" }));
  return screen.getByRole("region", { name: deckName });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("Vault / Deck Builder route", () => {
  it("switches mobile vault workspace panes", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const paneSwitcher = screen.getByRole("group", { name: "Workspace panes" });
    const vaultButton = within(paneSwitcher).getByRole("button", { name: "Vault workspace" });
    const deckButton = within(paneSwitcher).getByRole("button", { name: "Deck Builder workspace" });
    const vaultPane = screen.getByRole("region", { name: "Left pane" });
    const deckPane = screen.getByRole("region", { name: "Right pane" });

    expect(vaultButton.getAttribute("aria-pressed")).toBe("true");
    expect(deckButton.getAttribute("aria-pressed")).toBe("false");
    expect(vaultPane.className).toContain("psl-vault-mobile-pane-active");
    expect(deckPane.className).not.toContain("psl-vault-mobile-pane-active");

    await user.click(deckButton);

    expect(vaultButton.getAttribute("aria-pressed")).toBe("false");
    expect(deckButton.getAttribute("aria-pressed")).toBe("true");
    expect(vaultPane.className).not.toContain("psl-vault-mobile-pane-active");
    expect(deckPane.className).toContain("psl-vault-mobile-pane-active");

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(vaultButton);
    await user.keyboard("{Enter}");
    expect(vaultButton.getAttribute("aria-pressed")).toBe("true");
    expect(vaultPane.className).toContain("psl-vault-mobile-pane-active");
    expect(normalizedAppStyles).toContain(".psl-vault-mobile-pane-switcher {\n  display: none;");
    expect(normalizedAppStyles).toContain(".psl-vault-mobile-pane-switcher {\n    display: grid;");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-source-pane:not(.psl-vault-mobile-pane-active),\n  .psl-deck-builder-pane:not(.psl-vault-mobile-pane-active) {\n    display: none;"
    );
  });

  it("restores mobile vault scrolling", () => {
    expect(normalizedAppStyles).toContain(
      "@media screen and (max-width: 480px), screen and (max-height: 480px) {\n  html.psl-document-vault {\n    --bulma-body-overflow-y: auto;\n    overflow-y: auto;\n  }\n\n  .psl-app.psl-app-vault,\n  .psl-main.psl-main-vault,\n  .psl-main.psl-main-vault > .container,\n  .psl-main-vault .psl-vault-page {\n    height: auto;\n    overflow: visible;\n  }"
    );
  });

  it("auto-dismisses toast notifications after five seconds", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();

    render(
      <ToastNotification onDismiss={onDismiss} tone="success">
        Saved.
      </ToastNotification>
    );

    expect(screen.getByText("Saved.").closest(".psl-toast-notification")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(screen.getByText("Saved.")).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(onDismiss).toHaveBeenCalledOnce();
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("renders symmetric module homes and starts Vault and Decks empty before local user actions", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(
      within(mainNavigation).getByRole("link", { name: "Home" }).querySelector('img[src="/psl-symbol.png"]')
    ).toBeTruthy();
    expect(within(mainNavigation).getByRole("heading", { name: "Vault / Deck Builder" }).className).toContain(
      "psl-navbar-page-title"
    );
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    expect(screen.queryByRole("menuitem", { name: "Vault / Deck Builder" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Profile" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(document.documentElement.classList.contains("psl-document-vault")).toBe(true);
    expect(normalizedAppStyles).toContain(
      "html.psl-document-vault {\n  --bulma-body-overflow-y: hidden;\n  overflow-y: hidden;\n}"
    );
    expect(document.querySelector(".psl-app.psl-app-vault")).toBeTruthy();
    expect(document.querySelector("main.psl-main-vault")).toBeTruthy();
    expect(normalizedAppStyles).toContain(
      ".psl-app.psl-app-vault {\n  display: grid;\n  grid-template-rows: auto minmax(0, 1fr);\n  height: 100vh;\n  min-height: 0;\n  overflow: hidden;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-main.psl-main-vault {\n  height: auto;\n  min-height: 0;\n  padding: 0 1rem 0;\n  overflow: hidden;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-main-vault .psl-vault-page {\n  height: 100%;\n  min-height: 0;\n  overflow: hidden;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-main-vault .psl-vault-deck-workspace {\n  height: 100%;\n  min-height: 0;\n}"
    );
    expect(normalizedAppStyles).toContain("width: calc(100vw - 2rem);");
    expect(normalizedAppStyles).toContain("margin-right: calc(50% - 50vw + 1rem);");
    expect(normalizedAppStyles).toContain("margin-left: calc(50% - 50vw + 1rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-deck-workspace {\n  box-sizing: border-box;\n  display: grid;");
    expect(normalizedAppStyles).toContain("height: calc(100vh - 4.3125rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-deck-workspace {\n    grid-template-columns: 1fr;\n    height: auto;");
    expect(normalizedAppStyles).toContain(".psl-vault-search-panel {\n  position: relative;\n  z-index: 30;");
    expect(normalizedAppStyles).toContain("overflow: visible;");
    expect(normalizedAppStyles).toContain(".psl-vault-module-panel {\n  display: grid;");
    expect(normalizedAppStyles).toContain(".psl-vault-source-panel-header {\n  grid-column: 1 / -1;");
    expect(normalizedAppStyles).toContain(".psl-vault-search-panel .psl-vault-set-filter .psl-filter-dropdown-menu {\n  width: max(100%, 20rem);");
    expect(normalizedAppStyles).toContain(".psl-vault-card-list {\n  grid-template-rows: minmax(0, 1fr);");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-module-panel > .psl-vault-card-list,\n.psl-vault-module-panel > .psl-deck-builder-surface {\n  margin-top: -1px;",
    );
    expect(normalizedAppStyles).toContain(".psl-vault-card-scroll-area {\n  --psl-vault-search-card-gap: 1rem;\n  --psl-vault-search-card-min: 13.5rem;");
    expect(normalizedAppStyles).toContain("align-content: start;");
    expect(normalizedAppStyles).toContain(
      ".psl-vault-card-list > .psl-vault-card-scroll-area,\n.psl-deck-builder-surface > .psl-vault-card-scroll-area {\n  height: 100%;\n  max-height: none;\n  overflow-y: scroll;",
    );
    expect(normalizedAppStyles).toContain(".psl-vault-search-panel > .psl-vault-source-result-controls {\n  grid-column: 1 / -1;");
    expect(document.querySelector(".psl-vault-page .psl-mana-row")).toBeNull();
    expect(screen.queryByRole("tab", { name: "Search" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Vault" })).toBeNull();
    expect(screen.getByRole("button", { name: /open left card search/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open left vault/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open left decks/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open left decks/i }).querySelector(".lucide-wallet-cards")).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right card search/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open right vault/i }).className).toContain("psl-source-home-card");
    expect(screen.getByRole("button", { name: /open right decks/i }).className).toContain("psl-source-home-card");
    expect(screen.getByText("Left pane", { selector: ".psl-deck-builder-heading-label" })).toBeTruthy();
    expect(screen.getByText("Right pane", { selector: ".psl-deck-builder-heading-label" })).toBeTruthy();
    expect(normalizedAppStyles).toContain(".psl-source-home-grid {\n  --psl-source-home-columns: 3;");
    expect(normalizedAppStyles).toContain("--psl-source-home-columns: 3;");
    expect(normalizedAppStyles).toContain("grid-template-columns: repeat(var(--psl-source-home-columns), minmax(0, 1fr));");
    expect(normalizedAppStyles).toContain("align-content: center;");
    expect(normalizedAppStyles).toContain("align-items: center;");
    expect(normalizedAppStyles).toContain("justify-content: center;");
    expect(normalizedAppStyles).toContain("scrollbar-gutter: auto;");
    expect(screen.queryByLabelText("Card search")).toBeNull();
    expect(screen.queryByLabelText("Deck search")).toBeNull();

    const searchPanel = await openSourceFromHome(user, "Card Search", "left");
    const leftPaneContent = paneContent(searchPanel);
    expect(paneHeading(leftPaneContent, "Card Search")).toBeTruthy();
    expect(queryPaneHeading(leftPaneContent, "Left pane")).toBeNull();
    expect(screen.getByLabelText("Card search")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open right card search/i })).toBeNull();
    expect(screen.getByRole("button", { name: /open right vault/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right decks/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Set" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mana" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rarity" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Total mana" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
    expect(screen.getByLabelText("Cards per page")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Vault source pages" })).toBeTruthy();
    expect(screen.getByLabelText("Order source cards")).toBeTruthy();
    expect(within(searchPanel).getByText("Search to show cards.")).toBeTruthy();
    expect(within(paneContent(searchPanel)).getByText("Card Search").className).toContain("psl-vault-pane-heading-label");
    expect(within(searchPanel).queryByText("Results", { selector: ".psl-vault-result-heading" })).toBeNull();
    const sourceHomeButton = within(searchPanel).getByRole("button", { name: "Left home" });
    expect(sourceHomeButton.closest(".psl-vault-source-panel-header")).toBeTruthy();
    expect(sourceHomeButton.closest(".psl-vault-search-panel")).toBeTruthy();
    expect(sourceHomeButton.closest(".psl-vault-card-scroll-area")).toBeNull();
    expect(searchPanel.parentElement?.className).toContain("psl-vault-source-content");
    expect(within(searchPanel).queryByRole("heading", { name: "Search" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Deck 1" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Create deck" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Create deck" })).toBeNull();

    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    const rightPaneContent = paneContent(vaultPanel);
    expect(rightPaneContent.querySelector(".psl-vault-search-panel")?.className).toContain("psl-deck-search-panel");
    expect(paneHeading(rightPaneContent, "Vault")).toBeTruthy();
    expect(queryPaneHeading(rightPaneContent, "Right pane")).toBeNull();
    expect(paneHeading(leftPaneContent, "Card Search")).toBeTruthy();
    expect(within(vaultPanel).getByText("Search to show Vault cards.")).toBeTruthy();
    const rightVaultPane = vaultPanel.parentElement as HTMLElement;
    await user.click(within(rightVaultPane).getByRole("button", { name: "Search" }));
    expect(within(vaultPanel).getByText("Your Vault is empty.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Right home" }));
    expect(paneHeading(rightPaneContent, "Right pane")).toBeTruthy();
    expect(paneHeading(leftPaneContent, "Card Search")).toBeTruthy();
    await openPaneModule(user, "right", "Decks");
    expect(paneHeading(rightPaneContent, "Decks")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open left decks/i })).toBeNull();
    expect(screen.getByRole("button", { name: "Create deck" }).querySelector(".lucide-wallet-cards")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Deck 1" })).toBeNull();
    expect(screen.queryByLabelText("Deck search")).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Deck pages" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Deck 1" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Profile sections" })).toBeNull();
    expect(normalizedAppStyles).toContain(
      ".psl-vault-module-panel > .psl-vault-card-list,\n.psl-vault-module-panel > .psl-deck-builder-surface {\n  margin-top: -1px;",
    );
    expect(normalizedAppStyles).toContain(".psl-deck-builder-title-block {\n  display: grid;");
    expect(normalizedAppStyles).toContain(".psl-deck-home-open-button {\n  display: grid;");
    expect(normalizedAppStyles).toContain(".psl-deck-home-card-actions {\n  display: grid;");
    expect(normalizedAppStyles).toContain(".psl-toast-notification {\n  position: fixed;");
    expect(normalizedAppStyles).toContain("top: 1rem;\n  right: 1rem;");

    await user.click(screen.getByRole("button", { name: "Left home" }));
    expect(paneHeading(leftPaneContent, "Left pane")).toBeTruthy();
  });

  it("uses unique search field and source region ids when Search and Vault are open together", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    await openSourceFromHome(user, "Card Search", "left");
    await openSourceFromHome(user, "Vault", "right");

    const cardSearchFields = screen.getAllByLabelText("Card search") as HTMLInputElement[];
    expect(cardSearchFields).toHaveLength(2);
    expect(new Set(cardSearchFields.map((input) => input.id)).size).toBe(cardSearchFields.length);

    const sourceRegions = [
      screen.getByRole("region", { name: "Card Search" }),
      screen.getByRole("region", { name: "Vault" })
    ];
    expect(new Set(sourceRegions.map((region) => region.id)).size).toBe(sourceRegions.length);
  });

  it("opens Decks on the left pane and removes the right-side deck chooser", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const leftDeckPanel = await createDeckFromHome(user, "Left Deck", "left");
    expect(leftDeckPanel.closest(".psl-vault-source-content")).toBeTruthy();
    expect(within(leftDeckPanel).getByText("Empty deck")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /open right decks/i })).toBeNull();
    expect(screen.getByRole("button", { name: /open right card search/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right vault/i })).toBeTruthy();
  });

  it("keeps deck copy and delete actions on deck home instead of the active deck workspace", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const deckPanel = await createDeckFromHome(user, "Deck 1");
    const deckHomeButton = screen.getByRole("button", { name: "Deck home" });
    expect(deckHomeButton.querySelector(".lucide-wallet-cards")).toBeTruthy();
    expect(deckHomeButton.querySelector(".lucide-home")).toBeNull();
    expect(within(deckPanel).queryByRole("button", { name: "Copy Deck" })).toBeNull();
    expect(within(deckPanel).queryByRole("button", { name: "Delete Deck" })).toBeNull();
    expect(within(deckPanel).queryByRole("button", { name: "Move Earlier" })).toBeNull();
    expect(within(deckPanel).queryByRole("button", { name: "Move Later" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Deck home" }));
    const deckOneCard = screen.getByRole("button", { name: "Open Deck 1" }).closest(".psl-deck-home-card");
    expect(deckOneCard).toBeTruthy();
    expect(within(deckOneCard as HTMLElement).getByRole("button", { name: "Copy Deck 1" })).toBeTruthy();
    expect(within(deckOneCard as HTMLElement).getByRole("button", { name: "Delete Deck 1" })).toBeTruthy();

    await user.click(within(deckOneCard as HTMLElement).getByRole("button", { name: "Copy Deck 1" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-1/copy",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(screen.getByText("Deck copied.").closest(".psl-toast-notification")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open Deck 1 Copy" })).toBeTruthy();

    const deckOneCardAfterCopy = screen.getByRole("button", { name: "Open Deck 1" }).closest(".psl-deck-home-card");
    expect(deckOneCardAfterCopy).toBeTruthy();
    await user.click(within(deckOneCardAfterCopy as HTMLElement).getByRole("button", { name: "Delete Deck 1" }));
    const deleteDeckDialog = screen.getByRole("dialog", { name: "Delete Deck 1" });
    expect(within(deleteDeckDialog).getByText("Are you sure you want to delete this deck?")).toBeTruthy();
    await user.click(within(deleteDeckDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete Deck 1" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open Deck 1" })).toBeTruthy();

    await user.click(within(deckOneCardAfterCopy as HTMLElement).getByRole("button", { name: "Delete Deck 1" }));
    const confirmedDeleteDeckDialog = screen.getByRole("dialog", { name: "Delete Deck 1" });
    await user.click(within(confirmedDeleteDeckDialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-1",
        expect.objectContaining({ method: "DELETE" })
      );
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Open Deck 1" })).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Open Deck 1 Copy" })).toBeTruthy();
  });

  it("defaults profile deck size to 40", async () => {
    const fetchMock = vaultRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    await openPaneModule(user, "right", "Decks");
    await user.click(screen.getByRole("button", { name: "Create deck" }));

    const deckSizeSelect = screen.getByLabelText("Deck size") as HTMLSelectElement;
    expect(deckSizeSelect.value).toBe("40");
    expect([...deckSizeSelect.options].map((option) => option.value)).toEqual(["40", "60", "100"]);

    await user.type(screen.getByLabelText("Deck name"), "Forty Deck");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks",
        expect.objectContaining({
          body: JSON.stringify({ minimum_legal_card_count: 40, name: "Forty Deck" }),
          method: "POST"
        })
      );
    });
  });

  it("renders Vault result tiles and creates decks from the deck home", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    let searchPanel = await openSourceFromHome(user, "Card Search");
    expect(within(searchPanel).queryByRole("button", { name: "Card Search" })).toBeNull();
    expect(within(searchPanel).getByRole("button", { name: "Vault" })).toBeTruthy();

    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const sourceSwitchVaultPanel = screen.getByRole("region", { name: "Vault" });
    expect(within(sourceSwitchVaultPanel).getByRole("button", { name: "Card Search" })).toBeTruthy();
    expect(within(sourceSwitchVaultPanel).queryByRole("button", { name: "Vault" })).toBeNull();

    await user.click(within(sourceSwitchVaultPanel).getByRole("button", { name: "Card Search" }));
    searchPanel = screen.getByRole("region", { name: "Card Search" });
    await searchPaneCards(user, searchPanel, COUNTERSPELL_CARD.query);
    const counterspellImage = await within(searchPanel).findByRole("img", { name: COUNTERSPELL_CARD.name });
    expect(counterspellImage.getAttribute("src")).toContain("counterspell");
    await user.click(
      within(searchPanel).getByRole("button", {
        name: `View details for ${COUNTERSPELL_CARD.name}`
      })
    );
    const searchDialog = screen.getByRole("dialog", { name: `${COUNTERSPELL_CARD.name} details` });
    expect(searchDialog).toBeTruthy();
    await user.click(within(searchDialog).getByRole("button", { name: "Close card details" }));

    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    const lightningCard = within(vaultPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    expect(lightningCard.className).toContain("psl-vault-search-card-tile");
    expect(within(lightningCard).getByRole("img", { name: "Lightning Bolt" }).getAttribute("src")).toContain(
      BASE_LIGHTNING_BOLT_CARD.imageSrcIncludes ?? ""
    );
    const lightningButton = within(lightningCard).getByRole("button", {
      name: "View details for Lightning Bolt"
    });
    expect(lightningButton.className).toContain("psl-vault-search-card-button");
    await user.click(lightningButton);
    const dialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(dialog).getByText("Magic 2010 (M10) #146")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Close card details" }));

    await user.click(within(vaultPanel).getByRole("button", { name: "Decks" }));
    const deckOnePanel = await createDeckFromHome(user, "Deck 1");
    expect(paneContent(deckOnePanel).querySelector(".psl-vault-search-panel")?.className).toContain("psl-deck-search-panel");
    expect(screen.getByRole("button", { name: "Reset deck filters" }).closest(".psl-deck-reset-action-field")).toBeTruthy();
    expect(paneHeading(paneContent(deckOnePanel), "Decks")).toBeTruthy();
    expect(within(deckOnePanel).queryByText("Deck", { selector: ".psl-deck-builder-heading-label" })).toBeNull();
    expect(within(deckOnePanel).getByText("Deck 1 - 0 cards").className).toContain("psl-deck-builder-subheading");
    expect(within(deckOnePanel).getByText("0 total cards")).toBeTruthy();
    expect(within(deckOnePanel).getByRole("button", { name: "Deck home" }).closest(".psl-vault-source-panel-header")).toBeTruthy();
    expect(within(deckOnePanel).getByRole("navigation", { name: "Deck pages" }).closest(".psl-vault-search-panel")).toBeTruthy();
    await addSearchCardToDeck(user, searchPanel, deckOnePanel, COUNTERSPELL_CARD);
    expect(within(deckOnePanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    expect(within(deckOnePanel).getByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(within(deckOnePanel).getByText("1 total card")).toBeTruthy();
    await user.click(within(deckOnePanel).getByRole("button", { name: `View details for ${COUNTERSPELL_CARD.name}` }));
    const deckDialog = screen.getByRole("dialog", { name: "Counterspell details" });
    expect(deckDialog).toBeTruthy();
    await user.click(within(deckDialog).getByRole("button", { name: "Close card details" }));

    await user.click(screen.getByRole("button", { name: "Deck home" }));
    const deckTwoPanel = await createDeckFromHome(user, "Deck 2");
    await addSearchCardToDeck(user, searchPanel, deckTwoPanel, COUNTERSPELL_CARD);
    expect(within(deckTwoPanel).getByRole("img", { name: COUNTERSPELL_CARD.name })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Deck home" }));
    expect(screen.getByRole("button", { name: "Create deck" }).querySelector(".lucide-wallet-cards")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Create deck" }));
    expect(screen.getByRole("dialog", { name: "Create Deck" })).toBeTruthy();
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("Deck size")).toBeTruthy();
    await user.type(screen.getByLabelText("Deck name"), "League Practice");
    await user.selectOptions(screen.getByLabelText("Deck size"), "40");
    await user.click(saveButton);
    const createdDeckPanel = screen.getByRole("region", { name: "League Practice" });
    expect(createdDeckPanel.textContent).toContain("League Practice");
    expect(createdDeckPanel.textContent).toContain("0 cards");
    expect(screen.getByText("Empty deck")).toBeTruthy();
  }, 20000);

  it("keeps Card Search and Vault source filters separate when switching source choices", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

  it("uses the left source reset control without touching deck filters", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

  it("shows card selection controls after checking a tile and scopes bulk selection by pane", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel);

    await waitFor(() => {
      expect(screen.getByText("1-25 out of 305 cards")).toBeTruthy();
    });
    expect(within(searchPanel).queryByRole("button", { name: "Select all source cards" })).toBeNull();
    expect(normalizedAppStyles).toContain(".psl-vault-card-selection-hotspot:hover");
    expect(normalizedAppStyles).toContain(".psl-vault-search-card-tile-selection-mode .psl-vault-card-selection-hotspot");

    const sourceTile = within(searchPanel).getByRole("article", { name: "Avatar Aang" });
    const sourceCheckbox = within(sourceTile).getByRole("checkbox", { name: "Select Avatar Aang" });
    expect(sourceCheckbox.closest(".psl-vault-card-selection-hotspot")).toBeTruthy();
    await user.click(sourceCheckbox);

    expect((sourceCheckbox as HTMLInputElement).checked).toBe(true);
    expect(within(searchPanel).getByRole("button", { name: "Vault" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("button", { name: "Card Search" })).toBeNull();
    const sourceSelectAllButton = within(searchPanel).getByRole("button", { name: "Select all source cards" });
    const sourceSelectNoneButton = within(searchPanel).getByRole("button", { name: "Select none source cards" });
    expect(sourceSelectAllButton.textContent).toContain("All");
    expect(sourceSelectAllButton.textContent).not.toContain("Select all");
    expect(sourceSelectNoneButton.textContent).toContain("None");
    expect(sourceSelectNoneButton.textContent).not.toContain("Select none");
    expect(within(searchPanel).getAllByRole("checkbox", { name: /^Select / })).toHaveLength(25);

    await user.click(sourceSelectAllButton);
    expect(
      within(searchPanel)
        .getAllByRole("checkbox", { name: /^Select / })
        .every((checkbox) => (checkbox as HTMLInputElement).checked)
    ).toBe(true);

    await user.click(sourceSelectNoneButton);
    expect((sourceCheckbox as HTMLInputElement).checked).toBe(false);
    expect(within(searchPanel).queryByRole("button", { name: "Select all source cards" })).toBeNull();

    const deckPanel = await createDeckFromHome(user, "Selection Deck");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    const deckLightningTile = within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    await user.click(within(deckLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));

    expect(within(deckPanel).getByRole("button", { name: "Select all deck cards" })).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Select none deck cards" })).toBeTruthy();
    expect(within(searchPanel).queryByRole("button", { name: "Select all source cards" })).toBeNull();

    await user.type(screen.getByLabelText("Deck search"), "Serra");
    expect(within(deckPanel).queryByRole("button", { name: "Select all deck cards" })).toBeNull();
  }, 20000);

  it("lets selected Card Search and Vault cards adjust quantity before adding them to a deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const rightVaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, rightVaultPanel, BASE_LIGHTNING_BOLT_CARD, 4);
    await user.click(screen.getByRole("button", { name: "Right home" }));
    const deckPanel = await createDeckFromHome(user, "Quantity Deck");

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const getSearchPanel = () => screen.getByRole("region", { name: "Card Search" });
    const getSearchLightningTile = () => getNamedCardTile(getSearchPanel(), BASE_LIGHTNING_BOLT_CARD);
    let searchLightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(searchLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    const searchQuantityBadge = within(searchLightningTile).getByLabelText("1 selected Lightning Bolt card");
    expect(searchQuantityBadge.textContent).toBe("x1");
    await user.unhover(searchLightningTile);
    expect(within(searchLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();
    await user.hover(searchLightningTile);
    await waitFor(() => {
      expect(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    await user.hover(searchLightningTile);
    await waitFor(() => {
      expect(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    await user.hover(searchLightningTile);
    await waitFor(() => {
      expect(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(searchLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    searchLightningTile = getSearchLightningTile();
    await waitFor(() => {
      expect(within(searchLightningTile).getByLabelText("4 selected Lightning Bolt cards").textContent).toBe("x4");
    });
    await user.unhover(searchLightningTile);
    expect(within(searchLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();

    dragSelectedTileToTarget(searchLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("4 cards in Lightning Bolt stack").textContent).toBe("x4");
    });

    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    await searchPaneCards(user, leftVaultPanel, BASE_LIGHTNING_BOLT_CARD.query);
    const getLeftVaultPanel = () => screen.getByRole("region", { name: "Vault" });
    const getVaultLightningTile = () => getNamedCardTile(getLeftVaultPanel(), BASE_LIGHTNING_BOLT_CARD);
    let vaultLightningTile = await findNamedCardTile(leftVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(vaultLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    vaultLightningTile = getVaultLightningTile();
    const vaultQuantityBadge = within(vaultLightningTile).getByLabelText("1 selected Lightning Bolt card");
    expect(vaultQuantityBadge.textContent).toBe("x1");
    await user.unhover(vaultLightningTile);
    expect(within(vaultLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();
    await user.hover(vaultLightningTile);
    await waitFor(() => {
      expect(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    vaultLightningTile = getVaultLightningTile();
    await user.hover(vaultLightningTile);
    await waitFor(() => {
      expect(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
    });
    fireEvent.click(within(vaultLightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    vaultLightningTile = getVaultLightningTile();
    await waitFor(() => {
      expect(within(vaultLightningTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("x3");
    });
    await user.unhover(vaultLightningTile);
    expect(within(vaultLightningTile).queryByRole("button", { name: "Add one Lightning Bolt" })).toBeNull();

    dragSelectedTileToTarget(vaultLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("7 cards in Lightning Bolt stack").textContent).toBe("x7");
    });
  }, 20000);

  it("shows selected Card Search quantity after dropping multiple copies into Vault", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    let lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(lightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));

    for (let index = 0; index < 2; index += 1) {
      lightningTile = getNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
      await user.hover(lightningTile);
      await waitFor(() => {
        expect(within(lightningTile).getByRole("button", { name: "Add one Lightning Bolt" })).toBeTruthy();
      });
      fireEvent.click(within(lightningTile).getByRole("button", { name: "Add one Lightning Bolt" }));
    }

    lightningTile = getNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await waitFor(() => {
      expect(within(lightningTile).getByLabelText("3 selected Lightning Bolt cards").textContent).toBe("x3");
    });

    dragSelectedTileToTarget(lightningTile, vaultHomeCard);
    const rightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    const vaultLightningTile = await findNamedCardTile(rightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
  }, 10000);

  it("removes Vault cards when dragged outside Vault instead of into a deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD, 3);
    let vaultLightningTile = await findNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");

    const vaultDrag = dragEventInit();
    fireEvent.dragStart(vaultLightningTile, vaultDrag);
    fireEvent.mouseDown(vaultLightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(searchPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(vaultLightningTile, vaultDrag);

    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
    });
  }, 10000);

  it("removes deck cards when dragged outside the deck instead of touching Vault", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD, 3);
    await user.click(screen.getByRole("button", { name: "Left home" }));
    const deckPanel = await createDeckFromHome(user, "Drag Out Deck", "left");
    await addVaultCardToDeck(user, vaultPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 3);

    let deckLightningTile = await findNamedCardTile(deckPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(deckLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
    const vaultLightningTile = getNamedCardTile(vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");

    const deckDrag = dragEventInit();
    fireEvent.dragStart(deckLightningTile, deckDrag);
    fireEvent.mouseDown(deckLightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultPanel, { clientX: 80, clientY: 80 });
    fireEvent.dragEnd(deckLightningTile, deckDrag);

    await waitFor(() => {
      deckLightningTile = getNamedCardTile(deckPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(deckLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
    });
    expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
  }, 10000);

  it("drags unselected Card Search cards into Vault and decks as single copies", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    let lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);

    dragSelectedTileToTarget(lightningTile, vaultHomeCard);
    const rightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    let vaultLightningTile = await findNamedCardTile(rightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    expect(vaultLightningTile).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Right home" }));
    const reopenedVaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(lightningTile, reopenedVaultHomeCard);
    const reopenedRightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(reopenedRightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
    });

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    fireEvent.mouseDown(lightningTile, { clientX: 10, clientY: 10 });
    fireEvent.mouseUp(vaultLightningTile, { clientX: 80, clientY: 80 });
    await waitFor(() => {
      vaultLightningTile = getNamedCardTile(reopenedRightVaultPanel, BASE_LIGHTNING_BOLT_CARD);
      expect(within(vaultLightningTile).getByLabelText("3 cards in Lightning Bolt stack").textContent).toBe("x3");
    });

    const drag = dragEventInit();
    fireEvent.dragStart(lightningTile, drag);
    expect(drag.dataTransfer.setDragImage).toHaveBeenCalledOnce();
    fireEvent.dragEnd(lightningTile, drag);

    await user.click(screen.getByRole("button", { name: "Right home" }));
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query);
    lightningTile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    const deckPanel = await createDeckFromHome(user, "Unselected Drag Deck");

    dragSelectedTileToTarget(lightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    });

    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    vaultLightningTile = await findNamedCardTile(leftVaultPanel, BASE_LIGHTNING_BOLT_CARD);
    dragSelectedTileToTarget(vaultLightningTile, deckPanel);
    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("2 cards in Lightning Bolt stack").textContent).toBe("x2");
    });
  }, 10000);

  it("clears selected source cards when the search page changes", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel);
    await waitFor(() => {
      expect(screen.getByText("1-25 out of 305 cards")).toBeTruthy();
    });

    const avatarTile = within(searchPanel).getByRole("article", { name: AVATAR_AANG_CARD.name });
    await user.click(within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));

    expect(within(searchPanel).getByRole("button", { name: "Select all source cards" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /open right vault/i }).className).toContain(
      "psl-vault-drop-target"
    );

    await user.click(screen.getByRole("button", { name: "Next source page" }));

    await waitFor(() => {
      expect(screen.getByText("26-50 out of 305 cards")).toBeTruthy();
    });
    expect(
      within(screen.getByRole("region", { name: "Card Search" })).queryByRole("button", {
        name: "Select all source cards"
      })
    ).toBeNull();
    expect(screen.getByRole("button", { name: /open right vault/i }).className).not.toContain(
      "psl-vault-drop-target"
    );
  }, 20000);

  it("supports the colorless mana filter in Card Search, Vault, and active deck filters", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, ORNITHOPTER_CARD);
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(screen.getByRole("button", { name: "Right home" }));
    const deckPanel = await createDeckFromHome(user, "Colorless Deck");
    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    await addVaultCardToDeck(user, leftVaultPanel, deckPanel, ORNITHOPTER_CARD);
    await addVaultCardToDeck(user, leftVaultPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);

    await user.click(within(leftVaultPanel).getByRole("button", { name: "Card Search" }));
    const refreshedSearchPanel = screen.getByRole("region", { name: "Card Search" });
    await searchPaneCards(user, refreshedSearchPanel);
    await user.click(within(paneContent(refreshedSearchPanel)).getByRole("button", { name: "Mana" }));
    await user.click(within(paneContent(refreshedSearchPanel)).getByRole("checkbox", { name: "C" }));
    await submitPaneSearch(user, refreshedSearchPanel);
    expect(await within(refreshedSearchPanel).findByRole("img", { name: ORNITHOPTER_CARD.name })).toBeTruthy();
    expect(within(refreshedSearchPanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    await user.click(within(refreshedSearchPanel).getByRole("button", { name: "Vault" }));
    const refreshedVaultPanel = screen.getByRole("region", { name: "Vault" });
    await searchPaneCards(user, refreshedVaultPanel);
    await user.click(within(paneContent(refreshedVaultPanel)).getByRole("button", { name: "Mana" }));
    await user.click(within(paneContent(refreshedVaultPanel)).getByRole("checkbox", { name: "C" }));
    await submitPaneSearch(user, refreshedVaultPanel);
    expect(await within(refreshedVaultPanel).findByRole("img", { name: ORNITHOPTER_CARD.name })).toBeTruthy();
    expect(within(refreshedVaultPanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    await user.click(screen.getByRole("checkbox", { name: "C" }));
    expect(within(deckPanel).getByRole("img", { name: ORNITHOPTER_CARD.name })).toBeTruthy();
    expect(within(deckPanel).queryByRole("img", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
  }, 20000);

  it("drags all selected distinct source cards into a deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await searchPaneCards(user, searchPanel);
    const selectedTiles = within(searchPanel).getAllByRole("article").slice(0, 4);
    for (const tile of selectedTiles) {
      await user.click(within(tile).getByRole("checkbox"));
    }

    dragSelectedTileToTarget(selectedTiles[0] as HTMLElement, deckPanel);

    await waitFor(() => {
      expect(within(deckPanel).getByText("4 total cards")).toBeTruthy();
    });
  }, 10000);

  it("drops only the dragged selected card when related faces share printing details", async () => {
    const airNomad = {
      ...searchCardFixture({
        colors: ["U"],
        collectorNumber: "1",
        id: "aang-shared-printing",
        manaCost: "{1}{U}",
        manaValue: "2",
        name: "Aang, Air Nomad",
        rarity: "rare",
        setCode: "tla",
        setName: "Avatar: The Last Airbender",
        typeLine: "Creature - Avatar"
      }),
      image_uris: { normal: "https://cards.example.test/aang-air-nomad-shared.jpg" }
    };
    const airbendingMaster = {
      ...searchCardFixture({
        colors: ["U"],
        collectorNumber: "1",
        id: "aang-shared-printing",
        manaCost: "{1}{U}",
        manaValue: "2",
        name: "Aang, Airbending Master",
        rarity: "rare",
        setCode: "tla",
        setName: "Avatar: The Last Airbender",
        typeLine: "Creature - Avatar"
      }),
      image_uris: { normal: "https://cards.example.test/aang-airbending-master-shared.jpg" }
    };
    const duplicateIdCards = [airNomad, airbendingMaster];
    const airNomadTarget = { imageSrcIncludes: "aang-air-nomad-shared", name: "Aang, Air Nomad", query: "Aang" };
    const airbendingMasterTarget = { imageSrcIncludes: "aang-airbending-master-shared", name: "Aang, Airbending Master", query: "Aang" };
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fallbackFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/cards/search")) {
        return jsonResponse({
          items: duplicateIdCards,
          pagination: { limit: 25, offset: 0, has_more: false, total_count: duplicateIdCards.length }
        });
      }

      return fallbackFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await searchPaneCards(user, searchPanel, "Aang");
    const airNomadTile = getNamedCardTile(searchPanel, airNomadTarget);
    const airbendingMasterTile = getNamedCardTile(searchPanel, airbendingMasterTarget);

    await user.click(within(airNomadTile).getByRole("checkbox", { name: `Select ${airNomadTarget.name}` }));
    await user.click(within(airbendingMasterTile).getByRole("checkbox", { name: `Select ${airbendingMasterTarget.name}` }));
    expect((within(airNomadTile).getByRole("checkbox", { name: `Select ${airNomadTarget.name}` }) as HTMLInputElement).checked).toBe(true);
    expect((within(airbendingMasterTile).getByRole("checkbox", { name: `Select ${airbendingMasterTarget.name}` }) as HTMLInputElement).checked).toBe(true);

    dragSelectedTileToTarget(airNomadTile, deckPanel);

    await waitFor(() => {
      expect(within(deckPanel).getByRole("article", { name: airNomadTarget.name })).toBeTruthy();
    });
    expect(within(deckPanel).getByText("1 total card")).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: airNomadTarget.name }).getAttribute("src")).toContain("aang-air-nomad-shared");
    expect(within(deckPanel).queryByRole("article", { name: airbendingMasterTarget.name })).toBeNull();
    expect(consoleErrorSpy).not.toHaveBeenCalledWith(expect.stringContaining("Encountered two children with the same key"), expect.anything());
  }, 10000);

  it("keeps the drag preview image mounted through the first drag frame", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel, AVATAR_AANG_CARD.query ?? "");
    const avatarTile = await findNamedCardTile(searchPanel, AVATAR_AANG_CARD);
    await user.click(within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
      fillRect: vi.fn(),
      strokeRect: vi.fn()
    } as unknown as CanvasRenderingContext2D);
    vi.useFakeTimers();
    const drag = dragEventInit();
    const dragStartEvent = createEvent.dragStart(avatarTile, drag);
    Object.defineProperty(dragStartEvent, "clientX", { value: 120 });
    Object.defineProperty(dragStartEvent, "clientY", { value: 160 });
    fireEvent(avatarTile, dragStartEvent);
    const [dragPreview] = drag.dataTransfer.setDragImage.mock.calls[0];
    expect(dragPreview).toBeInstanceOf(HTMLCanvasElement);
    expect(drawImage).toHaveBeenCalledOnce();
    expect((dragPreview as HTMLElement).style.left).toBe("84px");
    expect((dragPreview as HTMLElement).style.top).toBe("109px");
    expect((dragPreview as HTMLElement).style.opacity).toBe("");
    expect((dragPreview as HTMLElement).style.zIndex).not.toBe("-1");

    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(document.body.contains(dragPreview as HTMLElement)).toBe(true);
  }, 10000);

  it("adds selected Card Search cards to Vault and decks, and Vault cards to decks through drag and drop targets", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    await searchPaneCards(user, searchPanel);
    await waitFor(() => {
      expect(screen.getByText("1-25 out of 305 cards")).toBeTruthy();
    });

    const avatarTile = within(searchPanel).getByRole("article", { name: AVATAR_AANG_CARD.name });
    await user.click(within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));
    const vaultHomeCard = screen.getByRole("button", { name: /open right vault/i });
    expect(vaultHomeCard.className).toContain("psl-vault-drop-target");

    const searchToVaultDrag = dragEventInit();
    fireEvent.dragStart(avatarTile, searchToVaultDrag);
    expect(searchToVaultDrag.dataTransfer.setDragImage).toHaveBeenCalledOnce();
    const [dragPreview] = searchToVaultDrag.dataTransfer.setDragImage.mock.calls[0];
    expect(dragPreview).toBeInstanceOf(HTMLCanvasElement);
    expect((dragPreview as HTMLElement).className).toBe("psl-vault-drag-preview-card");
    fireEvent.dragEnter(vaultHomeCard, searchToVaultDrag);
    fireEvent.dragOver(vaultHomeCard, searchToVaultDrag);
    fireEvent.drop(vaultHomeCard, searchToVaultDrag);
    fireEvent.dragEnd(avatarTile, searchToVaultDrag);

    const rightVaultPanel = await screen.findByRole("region", { name: "Vault" });
    await waitFor(() => {
      expect(within(rightVaultPanel).getByRole("article", { name: AVATAR_AANG_CARD.name })).toBeTruthy();
    });
    expect((within(avatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }) as HTMLInputElement).checked).toBe(false);


    await user.click(screen.getByRole("button", { name: "Right home" }));
    await user.click(within(searchPanel).getByRole("button", { name: "Vault" }));
    const leftVaultPanel = screen.getByRole("region", { name: "Vault" });
    const vaultAvatarTile = within(leftVaultPanel).getByRole("article", { name: AVATAR_AANG_CARD.name });
    await user.click(within(vaultAvatarTile).getByRole("checkbox", { name: `Select ${AVATAR_AANG_CARD.name}` }));

    const deckOnePanel = await createDeckFromHome(user, "Deck 1");
    expect(deckOnePanel.className).toContain("psl-deck-drop-target");
    await addVaultCardToDeck(user, leftVaultPanel, deckOnePanel, AVATAR_AANG_CARD);

    await user.click(within(leftVaultPanel).getByRole("button", { name: "Card Search" }));
    const leftSearchPanel = screen.getByRole("region", { name: "Card Search" });
    await addSearchCardToDeck(user, leftSearchPanel, deckOnePanel, COUNTERSPELL_CARD);

    expect(within(deckOnePanel).getByRole("article", { name: COUNTERSPELL_CARD.name })).toBeTruthy();
    expect(deckOnePanel.textContent).toContain("Deck 1");
    expect(deckOnePanel.textContent).toContain("2 cards");
    expect(within(deckOnePanel).getByText("2 total cards")).toBeTruthy();
  }, 10000);
  it("stacks duplicate deck cards by card name in the deck workspace", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 4);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    expect(within(deckPanel).getAllByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toHaveLength(1);
    expect(within(deckPanel).getByLabelText("4 cards in Lightning Bolt stack").textContent).toBe("x4");
    expect(within(deckPanel).getByText("1-2 out of 2 cards")).toBeTruthy();

    await searchPaneCards(user, searchPanel, PROMO_LIGHTNING_BOLT_CARD.query);
    await waitFor(() => {
      expect(within(searchPanel).getAllByRole("article", { name: PROMO_LIGHTNING_BOLT_CARD.name })).toHaveLength(2);
    });

    await addSearchCardToDeck(user, searchPanel, deckPanel, PROMO_LIGHTNING_BOLT_CARD);

    await waitFor(() => {
      expect(within(deckPanel).getByLabelText("5 cards in Lightning Bolt stack").textContent).toBe("x5");
    });
    expect(within(deckPanel).getAllByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toHaveLength(1);
    expect(within(deckPanel).getByText("1-2 out of 2 cards")).toBeTruthy();
  }, 20000);

  it("deletes all selected deck stacks from the active deck workspace", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    const lightningBoltTile = within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    const serraAngelTile = within(deckPanel).getByRole("article", { name: SERRA_ANGEL_CARD.name });
    await user.click(within(lightningBoltTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(serraAngelTile).getByRole("checkbox", { name: "Select Serra Angel" }));

    await user.click(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" }));
    const confirmDialog = screen.getByRole("dialog", { name: "Delete selected deck cards" });
    expect(
      within(confirmDialog).getByText("Are you sure you want to delete the selected cards from this deck?")
    ).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" })).toBeTruthy();

    await user.click(within(confirmDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete selected deck cards" })).toBeNull();
    expect(within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await user.click(within(deckPanel).getByRole("button", { name: "Delete selected deck cards" }));
    const confirmedDialog = screen.getByRole("dialog", { name: "Delete selected deck cards" });
    await user.click(within(confirmedDialog).getByRole("button", { name: "Delete" }));

    await waitFor(() => {
      expect(within(deckPanel).queryByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
      expect(within(deckPanel).queryByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeNull();
    });
    expect(within(deckPanel).getByText("Empty deck")).toBeTruthy();
    expect(within(deckPanel).queryByRole("button", { name: "Delete selected deck cards" })).toBeNull();
  }, 10000);

  it("shows tile delete actions for selected Vault and deck cards", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    expect(normalizedAppStyles).toContain(".psl-vault-card-quantity-controls {\n  position: absolute;");
    expect(normalizedAppStyles).toContain("top: 0.48rem;");
    expect(normalizedAppStyles).toContain("transform: translateX(-50%);");
    expect(normalizedAppStyles).toContain("pointer-events: none;");
    expect(normalizedAppStyles).not.toContain(".psl-vault-search-card-tile:focus-within .psl-vault-card-quantity-button,");
    expect(normalizedAppStyles).toContain(".psl-vault-search-card-frame > .psl-deck-card-stack-count {");
    expect(normalizedAppStyles).toContain("top: 1.25rem;\n  left: 50%;");
    expect(normalizedAppStyles).toContain("transform: translate(-50%, -100%);");
    expect(normalizedAppStyles).toContain(".psl-vault-card-delete-button");

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToVault(user, searchPanel, vaultPanel, SERRA_ANGEL_CARD);
    const getVaultPanel = () => screen.getByRole("region", { name: "Vault" });
    let vaultLightningTile = await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    expect(within(vaultLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();

    await user.click(within(vaultLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    vaultLightningTile = within(getVaultPanel()).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    await user.unhover(vaultLightningTile);
    expect(within(vaultLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();
    await user.hover(vaultLightningTile);
    const deleteVaultLightningButton = within(vaultLightningTile).getByRole("button", {
      name: "Delete Lightning Bolt"
    });
    expect(deleteVaultLightningButton.querySelector(".psl-vault-delete-symbol .ms-x")).toBeTruthy();
    fireEvent.click(deleteVaultLightningButton);
    await waitFor(() => {
      expect(within(getVaultPanel()).queryByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    });
    expect(within(getVaultPanel()).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();

    await user.click(within(vaultPanel).getByRole("button", { name: "Decks" }));
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD, 4);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);
    const getDeckPanel = () => screen.getByRole("region", { name: "Deck 1" });
    let deckLightningTile = within(deckPanel).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    expect(within(deckLightningTile).getByLabelText("4 cards in Lightning Bolt stack").textContent).toBe("x4");
    expect(within(deckLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();

    await user.click(within(deckLightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    deckLightningTile = within(getDeckPanel()).getByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name });
    await user.unhover(deckLightningTile);
    expect(within(deckLightningTile).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();
    await user.hover(deckLightningTile);
    const deleteDeckLightningButton = within(deckLightningTile).getByRole("button", {
      name: "Delete Lightning Bolt"
    });
    expect(deleteDeckLightningButton.querySelector(".psl-vault-delete-symbol .ms-x")).toBeTruthy();
    fireEvent.click(deleteDeckLightningButton);
    await waitFor(() => {
      expect(within(getDeckPanel()).queryByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeNull();
    });
    expect(within(getDeckPanel()).getByRole("article", { name: SERRA_ANGEL_CARD.name })).toBeTruthy();
    expect(within(deckPanel).getByText("1 out of 1 card")).toBeTruthy();
    expect(within(deckPanel).queryByRole("button", { name: "Delete Lightning Bolt" })).toBeNull();
  }, 20000);

  it("loads the saved profile vault and persists explicit vault saves", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(profileVaultEnvelope({ personalQuantity: 3, seasonFloorQuantity: 1 }));
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const vaultPanel = await openSourceFromHome(user, "Vault", "right");
    await user.click(within(vaultPanel.parentElement as HTMLElement).getByRole("button", { name: "Search" }));
    expect(await within(vaultPanel).findByRole("article", { name: BASE_LIGHTNING_BOLT_CARD.name })).toBeTruthy();

    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    const saveVaultButton = screen.getByRole("button", { name: "Save Vault" });
    await user.click(saveVaultButton);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/vault",
        expect.objectContaining({
          body: JSON.stringify({
            items: [
              {
                card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                personal_quantity: 3
              }
            ]
          }),
          method: "PUT"
        })
      );
    });
  });


  it("bulk deletes selected profile Vault cards and keeps season floor copies", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault") && init?.method === "PUT") {
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 0, seasonFloorQuantity: 1 }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(
          profileVaultEnvelope({
            items: [
              { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 2, seasonFloorQuantity: 1 },
              { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const vaultPanel = await openSourceFromHome(user, "Vault");
    await user.click(within(vaultPanel.parentElement as HTMLElement).getByRole("button", { name: "Search" }));
    expect(within(vaultPanel).queryByRole("button", { name: "Discard Vault" })).toBeNull();
    const bulkDeleteButton = within(vaultPanel).getByRole("button", { name: "Bulk delete selected Vault cards" });
    expect((bulkDeleteButton as HTMLButtonElement).disabled).toBe(true);
    const lightningTile = await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" });
    const serraTile = within(vaultPanel).getByRole("article", { name: "Serra Angel" });
    await user.click(within(lightningTile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    await user.click(within(serraTile).getByRole("checkbox", { name: "Select Serra Angel" }));

    expect((bulkDeleteButton as HTMLButtonElement).disabled).toBe(false);
    await user.click(bulkDeleteButton);

    await waitFor(() => {
      expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
      expect(within(vaultPanel).queryByRole("article", { name: "Serra Angel" })).toBeNull();
    });
    await user.click(within(vaultPanel).getByRole("button", { name: "Save Vault" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/vault",
        expect.objectContaining({
          body: JSON.stringify({
            items: [
              {
                card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                personal_quantity: 0
              }
            ]
          }),
          method: "PUT"
        })
      );
    });
  });

  it("loads saved profile decks and explicitly saves deck changes", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
        return jsonResponse(profileDeckListEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && init?.method === "POST") {
        return jsonResponse(profileDeckEnvelope(), { status: 201 });
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1")) {
        return jsonResponse(profileDeckDetailEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1/cards") && init?.method === "PUT") {
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              {
                cardId: BASE_LIGHTNING_BOLT_CARD.imageSrcIncludes ?? "lightning-bolt-m10-146",
                collectorNumber: PROFILE_VAULT_LIGHTNING_BOLT_CARD.collectorNumber,
                manaCost: PROFILE_VAULT_LIGHTNING_BOLT_CARD.manaCost,
                manaValue: PROFILE_VAULT_LIGHTNING_BOLT_CARD.manaValue,
                name: PROFILE_VAULT_LIGHTNING_BOLT_CARD.name,
                rarity: PROFILE_VAULT_LIGHTNING_BOLT_CARD.rarity,
                selectedCardId: "selected-1",
                setCode: PROFILE_VAULT_LIGHTNING_BOLT_CARD.setCode,
                setName: PROFILE_VAULT_LIGHTNING_BOLT_CARD.setName,
                typeLine: PROFILE_VAULT_LIGHTNING_BOLT_CARD.typeLine
              }
            ]
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);

    await user.click(screen.getByRole("button", { name: "Save Deck" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/decks/deck-1/cards",
        expect.objectContaining({
          body: JSON.stringify({
            cards: [{ card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id }]
          }),
          method: "PUT"
        })
      );
    });
  });

  it("hides ownership and minimum-size notification banners in the active deck workspace", async () => {
    const savedDeckCard = BASE_SEARCH_CARDS[2];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(profileVaultEnvelope());
      }
      if (url.pathname.endsWith("/profile/me/decks") && !init?.method) {
        return jsonResponse(
          profileDeckListEnvelope([
            {
              id: "deck-1",
              name: "Deck 1",
              minimum_legal_card_count: 40,
              card_count: 1,
              position: 0,
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ])
        );
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-1")) {
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              {
                cardId: savedDeckCard?.id ?? "serra-angel-dmu-32",
                collectorNumber: savedDeckCard?.collector_number ?? "32",
                manaCost: savedDeckCard?.mana_cost ?? "{3}{W}{W}",
                manaValue: savedDeckCard?.cmc ?? "5",
                name: savedDeckCard?.name ?? "Serra Angel",
                rarity: savedDeckCard?.rarity ?? "uncommon",
                selectedCardId: "selected-serra-1",
                setCode: savedDeckCard?.set.code ?? "dmu",
                setName: savedDeckCard?.set.name ?? "Dominaria United",
                typeLine: savedDeckCard?.type_line ?? "Creature - Angel"
              }
            ],
            minimumLegalCardCount: 40
          })
        );
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(within(deckPanel).getByText("1 out of 1 card")).toBeTruthy();
    expect(screen.queryByText("Ownership warnings match your last saved Vault state.")).toBeNull();
    expect(screen.queryByText("39 more cards needed to reach 40.")).toBeNull();
  });

  it("resets weekly add state to the current week instead of editing a prior week", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-06-09T12:00:00Z"));
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1") && !url.pathname.includes("/card-pool")) {
        return jsonResponse({
          season: {
            id: "season-1",
            name: "Week Two Season",
            status: "active",
            selected_set: { id: "set-1", code: "m10", name: "Magic 2010" },
            selected_set_id: "set-1",
            secondary_selected_set: null,
            secondary_selected_set_id: null,
            season_start_date: "2026-06-02",
            week_start_day: "tuesday",
            business_timezone: "UTC",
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
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission") && init?.method === "PUT") {
        return jsonResponse({
          submission: {
            week_number: 2,
            items: [{ card: selectedCard, finish: "nonfoil", quantity: 1 }],
            allowance: {
              week_number: 2,
              allowance_cards: 2,
              submitted_cards: 1,
              remaining_cards: 1,
              season_card_cap: 84,
              season_submitted_cards: 1,
              season_remaining_cards: 83,
              eligible: true
            }
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse({
          submission: {
            week_number: 2,
            items: [],
            allowance: {
              week_number: 2,
              allowance_cards: 2,
              submitted_cards: 0,
              remaining_cards: 2,
              season_card_cap: 84,
              season_submitted_cards: 0,
              season_remaining_cards: 84,
              eligible: true
            }
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/selected-set/cards")) {
        return jsonResponse({
          items: [selectedCard],
          pagination: { limit: 25, offset: 0, has_more: false, total_count: 1 }
        });
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=2",
        expect.anything()
      );
    });
    await user.click(await screen.findByRole("button", { name: "Weekly Add" }));
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(await within(dialog).findByRole("button", { name: "Add Lightning Bolt" }));
    await user.click(within(dialog).getByRole("button", { name: "Save Weekly Add" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission",
        expect.objectContaining({
          body: JSON.stringify({
            week_number: 2,
            items: [{ card_printing_id: selectedCard.id, finish: "nonfoil", quantity: 1 }]
          }),
          method: "PUT"
        })
      );
    });
  });

  it("opens the weekly add modal, blocks overage, submits quantities, and keeps selections", async () => {
    const selectedCard = BASE_SEARCH_CARDS[0] as SearchCardFixture;
    let savedQuantity = 0;
    const weeklySubmission = () => ({
      submission: {
        week_number: 1,
        items: savedQuantity
          ? [
              {
                card: selectedCard,
                finish: "nonfoil",
                quantity: savedQuantity
              }
            ]
          : [],
        allowance: {
          week_number: 1,
          allowance_cards: 2,
          submitted_cards: savedQuantity,
          remaining_cards: Math.max(0, 2 - savedQuantity),
          season_card_cap: 84,
          season_submitted_cards: savedQuantity,
          season_remaining_cards: Math.max(0, 84 - savedQuantity),
          eligible: true
        }
      }
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission") && init?.method === "PUT") {
        const requestBody = typeof init.body === "string" ? JSON.parse(init.body) : { items: [] };
        savedQuantity = Number(requestBody.items?.[0]?.quantity ?? 0);
        return jsonResponse(weeklySubmission());
      }
      if (url.pathname.endsWith("/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(weeklySubmission());
      }
      if (url.pathname.endsWith("/seasons/season-1/selected-set/cards")) {
        return jsonResponse({
          items: [selectedCard],
          pagination: { limit: 25, offset: 0, has_more: false, total_count: 1 }
        });
      }
      return vaultRouteFetch()(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await user.click(await screen.findByRole("button", { name: "Weekly Add" }));
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.type(within(dialog).getByLabelText("Card"), "Lightning");
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    await user.click(await within(dialog).findByRole("button", { name: "Add Lightning Bolt" }));

    const quantityInput = within(dialog).getByLabelText("Lightning Bolt quantity");
    await user.clear(quantityInput);
    await user.type(quantityInput, "3");
    await user.click(within(dialog).getByRole("button", { name: "Save Weekly Add" }));

    expect(within(dialog).getByText("Weekly Add cannot exceed 2 cards.")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/weekly-submission",
      expect.objectContaining({ method: "PUT" })
    );

    await user.clear(quantityInput);
    await user.type(quantityInput, "2");
    await user.click(within(dialog).getByRole("button", { name: "Save Weekly Add" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission",
        expect.objectContaining({
          body: JSON.stringify({
            week_number: 1,
            items: [{ card_printing_id: selectedCard.id, finish: "nonfoil", quantity: 2 }]
          }),
          method: "PUT"
        })
      );
    });

    await user.click(screen.getByRole("button", { name: "Close Weekly Add" }));
    await user.click(screen.getByRole("button", { name: "Weekly Add" }));
    expect((screen.getByLabelText("Lightning Bolt quantity") as HTMLInputElement).value).toBe("2");
  });

  it("keeps the season copy-limit warning banner in the active deck workspace", async () => {
    const savedDeckCard = BASE_SEARCH_CARDS[0];
    const cardSummary = {
      id: savedDeckCard?.id ?? "lightning-bolt-m10-146",
      name: savedDeckCard?.name ?? "Lightning Bolt",
      set: {
        id: `set-${savedDeckCard?.set.code ?? "m10"}`,
        code: savedDeckCard?.set.code ?? "m10",
        name: savedDeckCard?.set.name ?? "Magic 2010",
        released_at: null
      },
      collector_number: savedDeckCard?.collector_number ?? "146",
      rarity: savedDeckCard?.rarity ?? "common",
      mana_cost: savedDeckCard?.mana_cost ?? "{R}",
      cmc: Number(savedDeckCard?.cmc ?? "1"),
      type_line: savedDeckCard?.type_line ?? "Instant",
      oracle_text: null,
      image_uris: {
        normal: "https://cards.example.test/lightning-bolt-m10-146.jpg",
        small: "https://cards.example.test/lightning-bolt-m10-146-small.jpg"
      }
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/seasons/season-1") && !url.pathname.includes("/decks") && !url.pathname.includes("/card-pools")) {
        return jsonResponse({
          season: {
            id: "season-1",
            name: "Copy Limit Season",
            status: "active",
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
            owner: {
              id: "user-1",
              username: "planeswalker",
              display_name: "Planeswalker"
            },
            items: [
              {
                id: "season-entry-lightning-bolt",
                season_id: "season-1",
                owner_user_id: "user-1",
                card: cardSummary,
                finish: "nonfoil",
                quantity: 3,
                updated_at: "2026-06-05T12:00:00Z"
              }
            ],
            pagination: {
              limit: 200,
              offset: 0,
              has_more: false
            }
          }
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/decks/user-1") && !init?.method) {
        return jsonResponse({
          decks: [
            {
              id: "season-deck-1",
              season_id: "season-1",
              owner_user_id: "user-1",
              name: "Copy Limit Deck",
              minimum_legal_card_count: 1,
              max_copies_per_card: 2,
              card_count: 3,
              position: 0,
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ]
        });
      }
      if (url.pathname.endsWith("/seasons/season-1/decks/user-1/season-deck-1")) {
        return jsonResponse({
          deck: {
            id: "season-deck-1",
            season_id: "season-1",
            owner_user_id: "user-1",
            name: "Copy Limit Deck",
            minimum_legal_card_count: 1,
            max_copies_per_card: 2,
            card_count: 3,
            position: 0,
            created_at: "2026-06-05T12:00:00Z",
            updated_at: "2026-06-05T12:00:00Z",
            has_minimum_size_warning: false,
            minimum_size_shortfall: 0,
            has_ownership_warnings: false,
            has_copy_limit_warnings: true,
            groups: [
              {
                name: "Lightning Bolt",
                representative_card: cardSummary,
                total_quantity: 3,
                owned_quantity: 3,
                uncovered_quantity: 0,
                has_ownership_warning: false,
                allowed_quantity: 2,
                excess_quantity: 1,
                has_copy_limit_warning: true,
                selected_cards: ["selected-bolt-1", "selected-bolt-2", "selected-bolt-3"].map(
                  (selectedCardId) => ({
                    selected_card_id: selectedCardId,
                    is_owned: true,
                    has_ownership_warning: false,
                    card: cardSummary
                  })
                )
              }
            ]
          }
        });
      }
      if (url.pathname.endsWith("/cards/sets/search")) {
        return setSearchResponse(url);
      }
      if (url.pathname.endsWith("/cards/search")) {
        return cardSearchResponse(url);
      }
      return verifiedUserResponse();
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Season Vault" })).toBeTruthy();
    });
    expect(screen.getByRole("heading", { name: "Weekly Add" })).toBeTruthy();
    expect(screen.getByLabelText("Card")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Season Vault / Deck Builder" })).toBeNull();
    expect(screen.queryByText("Build season decks from your saved season card pool and export snapshots to your profile decks.")).toBeNull();

    const deckPanel = await openDeckFromHome(user, "Copy Limit Deck");
    expect(
      within(deckPanel).getByText("This deck exceeds the configured copy limit for at least one card.")
    ).toBeTruthy();
  });

  it("lets players flip transform cards and open styled card details from Vault Search", async () => {
    globalThis.fetch = vaultTransformRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

  it("filters the active deck cards independently from the source pane", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    const deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);
    const deckPageSizeSelect = screen.getByLabelText("Deck cards per page") as HTMLSelectElement;
    const deckPageSelect = screen.getByLabelText("Deck page") as HTMLSelectElement;
    const deckOrderSelect = screen.getByLabelText("Order deck cards") as HTMLSelectElement;
    const deckCardNames = () =>
      within(deckPanel)
        .getAllByRole("img")
        .map((image) => image.getAttribute("alt"));

    expect(deckPageSizeSelect.value).toBe("25");
    expect(deckPageSelect.value).toBe("1");
    expect(deckOrderSelect.value).toBe("collector_number_asc");
    expect(screen.getByRole("navigation", { name: "Deck pages" })).toBeTruthy();
    expect(deckPanel.querySelector(".psl-deck-card-scroll-area")).toBeTruthy();
    expect(within(deckPanel).getByText("1-2 out of 2 cards")).toBeTruthy();
    expect(screen.getByRole("button", { name: "First deck page" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Next deck page" })).toHaveProperty("disabled", true);
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();

    await user.selectOptions(deckOrderSelect, "mana_desc");
    expect(deckCardNames()).toEqual(["Serra Angel", "Lightning Bolt"]);

    await user.type(screen.getByLabelText("Deck search"), "Serra");
    expect(within(deckPanel).queryByRole("img", { name: "Lightning Bolt" })).toBeNull();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(within(deckPanel).getByText("1 out of 1 card")).toBeTruthy();

    await user.clear(screen.getByLabelText("Deck search"));
    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    await user.click(screen.getByRole("checkbox", { name: "R" }));
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Reset deck filters" }));
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();
    expect(within(deckPanel).getByText("1-2 out of 2 cards")).toBeTruthy();
  }, 10000);

  it("adapts right-side deck filter choices to the active deck", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

    const searchPanel = await openSourceFromHome(user, "Card Search");
    let deckPanel = await createDeckFromHome(user, "Deck 1");
    await addSearchCardToDeck(user, searchPanel, deckPanel, BASE_LIGHTNING_BOLT_CARD);
    await addSearchCardToDeck(user, searchPanel, deckPanel, SERRA_ANGEL_CARD);

    await user.click(screen.getByRole("button", { name: "Deck home" }));
    const deckTwoPanel = await createDeckFromHome(user, "Deck 2");
    await addSearchCardToDeck(user, searchPanel, deckTwoPanel, COUNTERSPELL_CARD);

    await user.click(screen.getByRole("button", { name: "Deck home" }));
    deckPanel = await openDeckFromHome(user, "Deck 1");
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).getByRole("img", { name: "Serra Angel" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Deck set" }));
    expect(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Dominaria United (DMU)" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Modern Horizons 2 (MH2)" })).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: "Magic 2010 (M10)" }));
    expect(within(deckPanel).getByRole("img", { name: "Lightning Bolt" })).toBeTruthy();
    expect(within(deckPanel).queryByRole("img", { name: "Serra Angel" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    expect(screen.getByRole("checkbox", { name: "R" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "W" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "U" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Deck home" }));
    deckPanel = await openDeckFromHome(user, "Deck 2");
    await waitFor(() => {
      expect(within(deckPanel).getByRole("img", { name: "Counterspell" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Deck mana" }));
    expect(screen.getByRole("checkbox", { name: "U" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "R" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "W" })).toBeNull();
  }, 10000);

  it("filters search cards by set, mana, rarity, and total mana", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Vault / Deck Builder" })).toBeTruthy();
    });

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

