import { afterEach, describe, expect, it, vi } from "vitest";

import { loadCard, searchCards, searchSelectedSetCards, searchSets } from "../../src/api/cards";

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
              released_at: "2010-07-16",
              icon_svg_uri: "https://svgs.scryfall.io/sets/m11.svg",
              group_code: "m11",
              group_name: "Magic 2011"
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
        pagination: { limit: 10, offset: 0, has_more: false, total_count: 332 }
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
    expect(result.items[0].set.iconSvgUri).toBe("https://svgs.scryfall.io/sets/m11.svg");
    expect(result.items[0].set).toMatchObject({ groupCode: "m11", groupName: "Magic 2011" });
    expect(result.pagination.totalCount).toBe(332);
  });

  it("searches all global cards when the query and filters are blank", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await searchCards({ query: "   " });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("serializes global card search multi-select filters and omits blank queries", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [],
        pagination: { limit: 10, offset: 0, has_more: false, total_count: 332 }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await searchCards({
      colors: ["r", "c", "W", "R"],
      limit: 10,
      manaValues: [" 2 ", "10+"],
      offset: 0,
      order: "mana_desc",
      query: "   ",
      rarities: [" Rare ", "mythic", "rare"],
      setCodes: [" FDN ", "m11", "fdn"]
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/search?sets=fdn%2Cm11&colors=R%2CC%2CW&rarity=rare%2Cmythic&mana_value=2%2C10%2B&order=mana_desc&limit=10&offset=0",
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

  it("lists global sets through the backend set search endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "set-1",
            code: "fdn",
            name: "Foundations",
            set_type: "core",
            released_at: "2024-11-15",
            card_count: 291,
            icon_svg_uri: "https://svgs.scryfall.io/sets/fdn.svg"
          }
        ],
        pagination: { limit: 100, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchSets({ limit: 100 });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/sets/search?limit=100&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(result.items[0]).toMatchObject({ code: "fdn", name: "Foundations" });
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

  it("loads one printing by id as card search lists it, for a card's own window (#475)", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        card: {
          id: "card 1",
          name: "Lightning Bolt",
          set: {
            id: "set-1",
            code: "m11",
            name: "Magic 2011",
            released_at: "2010-07-16",
            icon_svg_uri: null,
            group_code: null,
            group_name: null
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
          image_uris: {},
          finishes: ["nonfoil", "foil"]
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const card = await loadCard("card 1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/cards/card%201",
      expect.objectContaining({ credentials: "include" })
    );
    expect(card).toMatchObject({
      collectorNumber: "149",
      finishes: ["nonfoil", "foil"],
      id: "card 1",
      name: "Lightning Bolt",
      set: { code: "m11", name: "Magic 2011" }
    });
  });
});
