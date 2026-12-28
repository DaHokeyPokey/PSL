import { MemoryDataRouter } from "../dataRouter";
import { afterEach, expect, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";
import { readFileSync } from "node:fs";

import { AppRoutes } from "../../src/routes/AppRoutes";


export const originalFetch = globalThis.fetch;
export const appStyles = readFileSync("src/styles/app.css", "utf-8");
export const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");

// Every app.css selector that names the class in a rule that dims (opacity or filter).
export function dimmingSelectorsFor(className: string): string[] {
  const styles = normalizedAppStyles.replace(/\/\*[\s\S]*?\*\//g, "");
  return [...styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , declarations]) => /(^|[\s;])(opacity|filter):/.test(declarations ?? ""))
    .flatMap(([, selectors]) => (selectors ?? "").split(",").map((selector) => selector.trim()))
    .filter((selector) => selector.includes(className));
}

export type SearchCardFixture = {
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

export const SEARCH_SETS = [
  searchSetFixture("m10", "Magic 2010"),
  searchSetFixture("dmu", "Dominaria United"),
  searchSetFixture("mh2", "Modern Horizons 2"),
  searchSetFixture("tla", "Avatar: The Last Airbender"),
  searchSetFixture("tle", "Avatar: The Last Airbender Eternal", "tla", "Avatar: The Last Airbender"),
  searchSetFixture("eoe", "Edge of Eternities"),
  searchSetFixture("eos", "Edge of Eternities: Stellar Sights", "eoe", "Edge of Eternities")
];

export const BASE_SEARCH_CARDS: SearchCardFixture[] = [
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

export const TRANSFORM_SEARCH_CARD: SearchCardFixture = {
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

export const SEARCH_CARDS: SearchCardFixture[] = [
  ...BASE_SEARCH_CARDS,
  ...generatedSearchCards("tla", "Avatar: The Last Airbender", "TLA Fixture Card", "Avatar Aang"),
  ...generatedSearchCards("tle", "Avatar: The Last Airbender Eternal", "TLE Fixture Card"),
  ...generatedSearchCards("eoe", "Edge of Eternities", "EOE Fixture Card"),
  ...generatedSearchCards("eos", "Edge of Eternities: Stellar Sights", "EOS Fixture Card")
];

// The deck status row's "38 of 40 cards", whose number is in bold (#788): a text matcher for the whole count.
export function deckCount(text: string) {
  return (_content: string, element: Element | null) =>
    element?.classList.contains("psl-active-deck-count") === true && element.textContent === text;
}

// The results bar's count, bold numbers and all: "1–100 of 305" or "28 printings · 32 copies" (#788).
export function resultsCount(text: string) {
  return (_content: string, element: Element | null) =>
    element?.classList.contains("psl-vault-results-count") === true && element.textContent === text;
}

// The Weekly Add's Save button with its count of picks (#702); the confirm step's button is plain "Save Weekly Add".
export const SAVE_WEEKLY_ADD = /^Save Weekly Add · \d+$/;

// A Weekly Add meter's text, bold numbers and all: "This week 12 of 84 used" or "Season 87 of 84 · 3 over" (#702).
export function weeklyAddStat(text: string) {
  return (_content: string, element: Element | null) =>
    element?.classList.contains("psl-weekly-add-stat") === true && element.textContent === text;
}

// A Collection's set row reads "Magic 2010: 2 / 249" over its bar (#788).
export function setCompletionRow(text: string) {
  return (_content: string, element: Element | null) =>
    element?.tagName === "LI" && element.closest(".psl-collection-sets-list") !== null && element.textContent === text;
}

export function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

export function verifiedUserResponse(): Response {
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

// A synced set; a set with no Scryfall parent is its own group.
export function searchSetFixture(code: string, name: string, groupCode = code, groupName = name) {
  return {
    id: `set-${code}`,
    code,
    name,
    set_type: "expansion",
    released_at: null,
    card_count: null,
    icon_svg_uri: null,
    group_code: groupCode,
    group_name: groupName
  };
}

export function searchCardFixture({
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

export function generatedSearchCards(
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

export type ProfileVaultCardFixture = {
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
  // The finishes the printing comes in; nonfoil and foil when left out.
  finishes?: string[];
};

export function profileVaultCardFixture(card: SearchCardFixture): ProfileVaultCardFixture {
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
    imageSrcIncludes: card.id,
    finishes: card.finishes
  };
}

export const PROFILE_VAULT_LIGHTNING_BOLT_CARD = profileVaultCardFixture(BASE_SEARCH_CARDS[0] as SearchCardFixture);
export const PROFILE_VAULT_SERRA_ANGEL_CARD = profileVaultCardFixture(BASE_SEARCH_CARDS[2] as SearchCardFixture);

export function profileVaultEnvelope({
  card = PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  items,
  personalQuantity = 2,
  seasonFloorQuantity = 1,
  version = "vault-v1"
}: {
  card?: ProfileVaultCardFixture;
  items?: Array<{
    card: ProfileVaultCardFixture;
    // The row's finish (#577); nonfoil when left out.
    finish?: "etched" | "foil" | "nonfoil";
    personalQuantity: number;
    seasonFloorQuantity: number;
    seasonHolds?: Array<{ seasonId: string; seasonName: string; quantity: number }>;
  }>;
  personalQuantity?: number;
  seasonFloorQuantity?: number;
  version?: string;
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
        id: `profile-entry-${item.card.id}${item.finish && item.finish !== "nonfoil" ? `-${item.finish}` : ""}`,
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
          },
          finishes: item.card.finishes ?? ["nonfoil", "foil"]
        },
        finish: item.finish ?? "nonfoil",
        personal_quantity: item.personalQuantity,
        season_floor_quantity: item.seasonFloorQuantity,
        total_quantity: item.personalQuantity + item.seasonFloorQuantity,
        updated_at: "2026-06-04T12:00:00Z",
        season_holds: (item.seasonHolds ?? []).map((hold) => ({
          season_id: hold.seasonId,
          season_name: hold.seasonName,
          quantity: hold.quantity
        }))
      })),
      vault_version: version
    }
  };
}

export function profileDeckEnvelope({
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

export function profileDeckListEnvelope(decks: unknown[] = []): unknown {
  return { decks };
}

export function profileDeckDetailEnvelope({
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
      // Changes with the cards, as the server's does (#810).
      version: `profile-version-${cards.length}`,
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
                cmc: cards[0]?.manaValue ?? "1",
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
                  cmc: card.manaValue,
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

// One group of the server's answer to a deck draft's ownership check (#495).
export function ownershipCheckGroup(
  cardId: string,
  name: string,
  {
    allowed = null,
    excess = 0,
    total,
    uncovered = 0
  }: { allowed?: number | null; excess?: number; total: number; uncovered?: number }
): Record<string, unknown> {
  return {
    name,
    representative_card: {
      id: cardId,
      name,
      set: { id: "set-check", code: "chk", name: "Check Set", released_at: null },
      collector_number: "1",
      rarity: "common",
      mana_cost: null,
      cmc: null,
      type_line: null,
      oracle_text: null,
      image_uris: {}
    },
    total_quantity: total,
    owned_quantity: total - uncovered,
    uncovered_quantity: uncovered,
    has_ownership_warning: uncovered > 0,
    allowed_quantity: allowed,
    excess_quantity: excess,
    has_copy_limit_warning: excess > 0,
    selected_cards: []
  };
}

export function ownershipCheckBody(groups: Array<Record<string, unknown>>): unknown {
  return {
    has_ownership_warnings: groups.some((group) => group.has_ownership_warning === true),
    has_copy_limit_warnings: groups.some((group) => group.has_copy_limit_warning === true),
    groups
  };
}

// The draft an ownership check sent: printing id to copies.
export function ownershipCheckDraft(init?: RequestInit): Map<string, number> {
  const body = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as {
    cards?: Array<{ card_printing_id: string; quantity: number }>;
  };
  return new Map((body.cards ?? []).map((card) => [card.card_printing_id, card.quantity]));
}

// Creates profile decks, which each answer an empty detail (#810).
function createdDecksFetch() {
  const details = new Map<string, unknown>();
  return (url: URL, init?: RequestInit): Response | undefined => {
    if (url.pathname.endsWith("/profile/me/decks") && init?.method === "POST") {
      const requestBody = typeof init.body === "string" ? JSON.parse(init.body) : {};
      const deck = {
        deckId: `deck-${details.size + 1}`,
        minimumLegalCardCount: Number(requestBody.minimum_legal_card_count ?? 60),
        name: typeof requestBody.name === "string" ? requestBody.name : `Deck ${details.size + 1}`
      };
      details.set(deck.deckId, profileDeckDetailEnvelope(deck));
      return jsonResponse(profileDeckEnvelope(deck), { status: 201 });
    }
    const detail = init?.method ? undefined : details.get(url.pathname.split("/profile/me/decks/")[1] ?? "");
    return detail ? jsonResponse(detail) : undefined;
  };
}

export function vaultRouteFetch() {
  const createdDecks = createdDecksFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    // An all-clear answer; a test that needs warnings answers the check itself.
    if (url.pathname.endsWith("/ownership-check")) {
      return jsonResponse(ownershipCheckBody([]));
    }
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse({ vault: { owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" }, items: [] } });
    }
    const createdDeck = createdDecks(url, init);
    if (createdDeck) {
      return createdDeck;
    }
    if (url.pathname.endsWith("/profile/me/decks/deck-1/copy") && init?.method === "POST") {
      return jsonResponse(
        profileDeckEnvelope({
          deckId: "deck-copy-1",
          name: "Deck 1 Copy",
          position: 2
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

export function vaultTransformRouteFetch() {
  const createdDecks = createdDecksFetch();
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    if (url.pathname.endsWith("/profile/me/vault")) {
      return jsonResponse({ vault: { owner: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" }, items: [] } });
    }
    const createdDeck = createdDecks(url, init);
    if (createdDeck) {
      return createdDeck;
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

export function requestUrl(input: RequestInfo | URL): URL {
  const rawUrl =
    typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  return new URL(rawUrl, "http://localhost");
}

export type HeldSave = { answer?: (response: Response | Promise<Response>) => void };

// Serves baseFetch, but holds the save PUT to savePath until the test answers it.
export function holdSave(
  baseFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  savePath: string
): HeldSave {
  const save: HeldSave = {};
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "PUT" && requestUrl(input).pathname.endsWith(savePath)
      ? new Promise<Response>((resolve) => {
          save.answer = resolve;
        })
      : baseFetch(input, init)
  ) as unknown as typeof fetch;
  return save;
}

export function setSearchResponse(url: URL): Response {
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

export function cardSearchResponse(url: URL): Response {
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

export function splitParam(value: string | null): string[] {
  return value ? value.split(",").filter((item) => item.trim().length > 0) : [];
}

export function cardMatchesSearch(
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

export function orderSearchCards(cards: SearchCardFixture[], order: string): SearchCardFixture[] {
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

export function rarityRank(rarity: string): number {
  return ["common", "uncommon", "rare", "mythic"].indexOf(rarity);
}

export function renderVaultRoute() {
  return render(
    <MemoryDataRouter initialEntries={["/vault"]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

export function renderSeasonVaultRoute(seasonId = "season-1") {
  return render(
    <MemoryDataRouter initialEntries={[`/seasons/${seasonId}/season-vault-deck-builder`]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

export function dragEventInit() {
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

export type VaultPane = "left" | "right";
export type VaultModule = "Card Search" | "Vault" | "Decks";
export type TestCardTarget = {
  imageSrcIncludes?: string;
  name: string;
  query?: string;
};
export type CardTileFinder = (role: "article", options: { name: string }) => HTMLElement[];

export const BASE_LIGHTNING_BOLT_CARD: TestCardTarget = {
  imageSrcIncludes: "lightning-bolt-m10-146",
  name: "Lightning Bolt",
  query: "Lightning"
};
export const PROMO_LIGHTNING_BOLT_CARD: TestCardTarget = {
  imageSrcIncludes: "lightning-bolt-promo-001",
  name: "Lightning Bolt",
  query: "Lightning"
};
export const ORNITHOPTER_CARD: TestCardTarget = { name: "Ornithopter", query: "Ornithopter" };
export const SERRA_ANGEL_CARD: TestCardTarget = { name: "Serra Angel", query: "Serra" };
export const COUNTERSPELL_CARD: TestCardTarget = { name: "Counterspell", query: "Counterspell" };
export const AVATAR_AANG_CARD: TestCardTarget = {
  imageSrcIncludes: "tla-fixture-001",
  name: "Avatar Aang",
  query: "Avatar Aang"
};

export async function openPaneModule(user: ReturnType<typeof userEvent.setup>, pane: VaultPane, moduleName: VaultModule) {
  // The season workspace names its decks module Season Decks. An empty pane opens it from its tile, an open one from its tab (#674).
  const trigger = screen.queryByRole("button", { name: new RegExp(`open ${pane} (season )?${moduleName}`, "i") });
  if (trigger) {
    await user.click(trigger);
    return;
  }
  const paneElement = document.getElementById(pane === "left" ? "vault-workspace-pane" : "deck-builder-workspace-pane");
  const tab = paneElement
    ? within(paneElement).queryByRole("tab", { name: new RegExp(`^(season )?${moduleName}$`, "i") })
    : null;
  if (tab && tab.getAttribute("aria-selected") !== "true") {
    await user.click(tab);
  }
}

export async function openDeckFromHome(user: ReturnType<typeof userEvent.setup>, deckName: string, pane: VaultPane = "right") {
  await openPaneModule(user, pane, "Decks");
  const deckHomeButton = screen.queryByRole("button", { name: /^Back to (Season )?decks$/i });
  if (deckHomeButton && screen.queryByRole("button", { name: new RegExp(`^${deckName}.*cards`) }) === null) {
    await user.click(deckHomeButton);
  }
  await user.click(screen.getByRole("button", { name: new RegExp(`^${deckName}.*cards`) }));
  return screen.getByRole("region", { name: deckName });
}

export async function openSourceFromHome(
  user: ReturnType<typeof userEvent.setup>,
  sourceName: "Card Search" | "Vault",
  pane: VaultPane = "left"
) {
  await openPaneModule(user, pane, sourceName);
  return screen.getByRole("region", { name: new RegExp(`^${sourceName}$`, "i") });
}

// The pane holds its module's rows and cards (#674); the region is the pane itself.
export function paneContent(panel: HTMLElement): HTMLElement {
  return panel;
}

// A pane is named for the module it shows (#682), so its id finds it whatever it shows.
export function workspacePane(pane: VaultPane): HTMLElement {
  const element = document.getElementById(pane === "left" ? "vault-workspace-pane" : "deck-builder-workspace-pane");
  if (!element) {
    throw new Error(`Unable to find the ${pane} pane.`);
  }
  return element;
}

export function paneHeading(container: HTMLElement, label: string) {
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

export function queryPaneHeading(container: HTMLElement, label: string) {
  const matchingHeading = [
    ...container.querySelectorAll(".psl-vault-pane-heading-label, .psl-deck-builder-heading-label, .psl-vault-result-heading")
  ].find(
    (element) => element.textContent?.trim() === label
  );
  return (matchingHeading as HTMLElement | undefined) ?? null;
}

export async function submitPaneSearch(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) {
  await user.click(within(paneContent(panel)).getByRole("button", { name: "Search" }));
}

export function resolveNamedCardTile(panel: HTMLElement, card: TestCardTarget, findAll: CardTileFinder) {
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

export async function findNamedCardTile(panel: HTMLElement, card: TestCardTarget) {
  await within(panel).findAllByRole("article", { name: card.name });
  return resolveNamedCardTile(panel, card, within(panel).getAllByRole);
}

export function getNamedCardTile(panel: HTMLElement, card: TestCardTarget) {
  return resolveNamedCardTile(panel, card, within(panel).getAllByRole);
}

export async function searchPaneCards(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement, query = "") {
  const searchInput = within(paneContent(panel)).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement;
  await user.clear(searchInput);
  if (query.length > 0) {
    await user.type(searchInput, query);
  }
  await submitPaneSearch(user, panel);
}

// Waits until the pane shows the named module (#682), and returns the pane.
export async function paneShowing(pane: HTMLElement, moduleName: string): Promise<HTMLElement> {
  await waitFor(() => expect(pane.getAttribute("aria-label")).toBe(moduleName));
  return pane;
}

// A pane is the region its module is named for (#682); its module panel inside takes the drop.
export function paneDropTarget(target: HTMLElement): HTMLElement {
  const isPane = target.id === "vault-workspace-pane" || target.id === "deck-builder-workspace-pane";
  return isPane ? (target.querySelector<HTMLElement>(".psl-vault-module-panel") ?? target) : target;
}

export function dragSelectedTileToTarget(tile: HTMLElement, target: HTMLElement) {
  const drag = dragEventInit();
  const dropTarget = paneDropTarget(target);
  fireEvent.dragStart(tile, drag);
  fireEvent.dragEnter(dropTarget, drag);
  fireEvent.dragOver(dropTarget, drag);
  fireEvent.drop(dropTarget, drag);
  fireEvent.dragEnd(tile, drag);
}

export async function addSearchCardToVault(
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

export async function addSearchCardToDeck(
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

export async function addVaultCardToDeck(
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

export async function createDeckFromHome(
  user: ReturnType<typeof userEvent.setup>,
  deckName: string,
  pane: VaultPane = "right",
  deckSize = "60"
) {
  await openPaneModule(user, pane, "Decks");
  const deckHomeButton = screen.queryByRole("button", { name: /^Back to (Season )?decks$/i });
  if (deckHomeButton) {
    await user.click(deckHomeButton);
  }
  await user.click(screen.getByRole("button", { name: /^New (season )?deck$/i }));
  await user.type(screen.getByLabelText("Deck name"), deckName);
  await user.selectOptions(screen.getByLabelText("Deck size"), deckSize);
  await user.click(screen.getByRole("button", { name: "Save" }));
  await confirmStep(user, "Create deck");
  return screen.getByRole("region", { name: deckName });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
  vi.restoreAllMocks();
  // An open deck's Grid or List is remembered (#788); every test starts in Grid.
  window.localStorage.removeItem("psl.deckCards.view");
});

export function weeklyAddPreviewEnvelope(rows: Record<string, unknown>[]) {
  const count = (status: string) => rows.filter((row) => row.status === status).length;
  return {
    preview: {
      status: "ready",
      destination: "season_weekly_add",
      source_format: "text",
      filename: null,
      provider_hint: null,
      worksheets: [],
      selected_worksheet: null,
      total_rows: rows.length,
      counts: {
        exact: count("exact"),
        inferred: 0,
        ambiguous: 0,
        unresolved: count("unresolved"),
        unsupported: 0,
        parse_error: 0
      },
      rows,
      candidate_sets: []
    }
  };
}

export function previewRow(
  lineNumber: number,
  quantity: number,
  printing: ReturnType<typeof importPrinting> | null,
  finishHint: string | null = null
) {
  return {
    line_number: lineNumber,
    status: "exact",
    issue: null,
    source_text: `${quantity} ${printing?.name ?? "Card"}`,
    quantity,
    card_name: printing?.name ?? null,
    section: "collection",
    set_code: null,
    collector_number: null,
    scryfall_id: null,
    finish_hint: finishHint,
    source_metadata: {},
    printing,
    candidate_set: null,
    candidate_count: 0
  };
}

export function importPrinting(id: string, name: string, finishes: string[]) {
  return {
    id,
    name,
    collector_number: "1",
    rarity: "common",
    finishes,
    set: { id: "set-m10", code: "m10", name: "Magic 2010", released_at: null }
  };
}
