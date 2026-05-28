import { afterEach, describe, expect, it, vi } from "vitest";

import { searchCards, searchSelectedSetCards, searchSets } from "../../src/api/cards";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("card search API", () => {
  it("searches global cards through the backend card search endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "card-1",
            name: "Lightning Bolt",
            set: {
              id: "set-1",
              code: "m11",
              name: "Magic 2011",
              released_at: "2010-07-16"
            },
            collector_number: "149",
            rarity: "common",
            mana_cost: "{R}",
            cmc: "1",
            type_line: "Instant",
            oracle_text: "Lightning Bolt deals 3 damage to any target.",
            power: null,
            toughness: null,
            colors: ["R"],
            color_identity: ["R"],
            keywords: [],
            layout: "normal",
            image_uris: { normal: "https://cards.scryfall.io/normal/front/test.jpg" },
            finishes: ["nonfoil", "foil"]
          }
        ],
        pagination: { limit: 10, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchCards({ limit: 10, offset: 0, query: "Lightning Bolt" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?q=Lightning+Bolt&limit=10&offset=0",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ Accept: "application/json" })
      })
    );
    expect(result.items[0].name).toBe("Lightning Bolt");
    expect(result.items[0].set.name).toBe("Magic 2011");
  });

  it("serializes global card search filters and omits blank queries", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [],
        pagination: { limit: 10, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await searchCards({
      colors: ["r", "W", "R"],
      limit: 10,
      manaValue: " 2 ",
      offset: 0,
      query: "   ",
      rarity: " Rare ",
      setQuery: " Magic 2011 "
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?set=Magic+2011&colors=R%2CW&rarity=rare&mana_value=2&limit=10&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("searches global sets through the backend set search endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "set-1",
            code: "m11",
            name: "Magic 2011",
            set_type: "core",
            released_at: "2010-07-16",
            card_count: 249,
            icon_svg_uri: "https://svgs.scryfall.io/sets/m11.svg"
          }
        ],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchSets({ query: "Magic 2011" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/sets/search?q=Magic+2011&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(result.items[0]).toMatchObject({ code: "m11", name: "Magic 2011" });
  });

  it("browses season selected-set cards through the scoped backend endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "card-1",
            name: "Helpful Hunter",
            set: {
              id: "set-1",
              code: "fdn",
              name: "Foundations",
              released_at: "2024-11-15"
            },
            collector_number: "16",
            rarity: "common",
            mana_cost: "{1}{W}",
            cmc: "2",
            type_line: "Creature - Cat",
            oracle_text: "When this creature enters, gain 1 life.",
            power: "1",
            toughness: "1",
            colors: ["W"],
            color_identity: ["W"],
            keywords: [],
            layout: "normal",
            image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" },
            finishes: ["nonfoil"]
          }
        ],
        pagination: { limit: 10, offset: 5, has_more: true }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchSelectedSetCards({
      seasonId: "season-1",
      limit: 10,
      offset: 5,
      query: "Helpful Hunter"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/selected-set/cards?q=Helpful+Hunter&limit=10&offset=5",
      expect.objectContaining({ credentials: "include" })
    );
    expect(result.items[0].name).toBe("Helpful Hunter");
    expect(result.pagination.hasMore).toBe(true);
  });

  it("omits blank selected-set queries when browsing a season set", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await searchSelectedSetCards({ seasonId: "season-1", query: "   " });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/selected-set/cards?limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });
});
