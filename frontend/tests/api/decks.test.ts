import { afterEach, describe, expect, it, vi } from "vitest";

import {
  checkProfileDeckOwnership,
  checkSeasonDeckOwnership,
  copyProfileDeck,
  copySeasonDeck,
  createProfileDeck,
  createSeasonDeck,
  deleteProfileDeck,
  deleteSeasonDeck,
  exportSeasonDeckToProfile,
  loadProfileDeck,
  loadProfileDeckCardUsage,
  loadProfileDecks,
  loadSeasonCardUsage,
  loadSeasonDeck,
  loadSeasonDecks,
  renameProfileDeck,
  renameSeasonDeck,
  reorderProfileDecks,
  reorderSeasonDecks,
  saveProfileDeckCards,
  saveSeasonDeckCards,
  setProfileDeckCover,
  setSeasonDeckCover
} from "../../src/api/decks";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function profileDeckListEnvelope(): unknown {
  return {
    decks: [
      {
        id: "deck-1",
        name: "Profile Burn",
        minimum_legal_card_count: 60,
        card_count: 2,
        position: 0,
        created_at: "2026-06-05T12:00:00Z",
        updated_at: "2026-06-05T12:00:00Z"
      }
    ]
  };
}

function profileDeckEnvelope(): unknown {
  return {
    deck: {
      id: "deck-1",
      name: "Profile Burn",
      minimum_legal_card_count: 60,
      card_count: 2,
      position: 0,
      created_at: "2026-06-05T12:00:00Z",
      updated_at: "2026-06-05T12:00:00Z"
    }
  };
}

function profileDeckDetailEnvelope(): unknown {
  return {
    deck: {
      id: "deck-1",
      name: "Profile Burn",
      minimum_legal_card_count: 60,
      card_count: 2,
      position: 0,
      created_at: "2026-06-05T12:00:00Z",
      updated_at: "2026-06-05T12:00:00Z",
      has_ownership_warnings: true,
      version: "profile-version",
      groups: [
        {
          name: "Lightning Bolt",
          representative_card: {
            id: "card-1",
            name: "Lightning Bolt",
            set: {
              id: "set-1",
              code: "m10",
              name: "Magic 2010",
              released_at: "2009-07-17"
            },
            collector_number: "146",
            rarity: "common",
            mana_cost: "{R}",
            cmc: "1",
            type_line: "Instant",
            oracle_text: "Lightning Bolt deals 3 damage to any target.",
            image_uris: {
              small: "https://cards.example.test/lightning-bolt-small.jpg"
            }
          },
          total_quantity: 2,
          owned_quantity: 1,
          uncovered_quantity: 1,
          has_ownership_warning: true,
          selected_cards: [
            {
              selected_card_id: "selected-1",
              is_owned: true,
              has_ownership_warning: false,
              card: {
                id: "card-1",
                name: "Lightning Bolt",
                set: {
                  id: "set-1",
                  code: "m10",
                  name: "Magic 2010",
                  released_at: "2009-07-17",
                  icon_svg_uri: "https://svgs.scryfall.io/sets/m10.svg",
                  group_code: "m10",
                  group_name: "Magic 2010"
                },
                collector_number: "146",
                rarity: "common",
                mana_cost: "{R}",
                cmc: "1",
                type_line: "Instant",
                oracle_text: "Lightning Bolt deals 3 damage to any target.",
                image_uris: {
                  small: "https://cards.example.test/lightning-bolt-small.jpg"
                }
              }
            },
            {
              selected_card_id: "selected-2",
              is_owned: false,
              has_ownership_warning: true,
              card: {
                id: "card-2",
                name: "Lightning Bolt",
                set: {
                  id: "set-2",
                  code: "slp",
                  name: "Secret Lair Promo",
                  released_at: "2024-03-01"
                },
                collector_number: "001",
                rarity: "rare",
                mana_cost: "{R}",
                cmc: "1",
                type_line: "Instant",
                oracle_text: "Lightning Bolt deals 3 damage to any target.",
                image_uris: {
                  small: "https://cards.example.test/lightning-bolt-promo-small.jpg"
                }
              }
            }
          ]
        }
      ]
    }
  };
}

function seasonDeckListEnvelope(): unknown {
  return {
    decks: [
      {
        id: "season-deck-1",
        season_id: "season-1",
        owner_user_id: "user-1",
        name: "Season Main",
        minimum_legal_card_count: 40,
        max_copies_per_card: 1,
        card_count: 3,
        position: 0,
        created_at: "2026-06-05T12:00:00Z",
        updated_at: "2026-06-05T12:00:00Z"
      }
    ]
  };
}

function seasonDeckEnvelope(): unknown {
  return {
    deck: {
      id: "season-deck-1",
      season_id: "season-1",
      owner_user_id: "user-1",
      name: "Season Main",
      minimum_legal_card_count: 40,
      max_copies_per_card: 1,
      card_count: 3,
      position: 0,
      created_at: "2026-06-05T12:00:00Z",
      updated_at: "2026-06-05T12:00:00Z"
    }
  };
}

function seasonDeckDetailEnvelope(): unknown {
  const card = {
    id: "card-1",
    name: "Helpful Hunter",
    set: {
      id: "set-1",
      code: "fdn",
      name: "Foundations",
      released_at: "2024-11-15"
    },
    collector_number: "016",
    rarity: "common",
    mana_cost: "{1}{W}",
    cmc: "2",
    type_line: "Creature - Cat",
    oracle_text: "When Helpful Hunter enters, gain 1 life.",
    image_uris: {
      small: "https://cards.example.test/helpful-hunter-small.jpg"
    }
  };
  return {
    deck: {
      id: "season-deck-1",
      season_id: "season-1",
      owner_user_id: "user-1",
      name: "Season Main",
      minimum_legal_card_count: 40,
      max_copies_per_card: 1,
      card_count: 3,
      position: 0,
      created_at: "2026-06-05T12:00:00Z",
      updated_at: "2026-06-05T12:00:00Z",
      has_minimum_size_warning: true,
      minimum_size_shortfall: 37,
      has_ownership_warnings: true,
      has_copy_limit_warnings: true,
      version: "season-version",
      groups: [
        {
          name: "Helpful Hunter",
          representative_card: card,
          total_quantity: 3,
          owned_quantity: 2,
          uncovered_quantity: 1,
          has_ownership_warning: true,
          has_copy_limit_warning: true,
          allowed_quantity: 1,
          excess_quantity: 2,
          selected_cards: [1, 2, 3].map((copy) => ({
            selected_card_id: `selected-hunter-${copy}`,
            is_owned: copy < 3,
            has_ownership_warning: copy === 3,
            card
          }))
        }
      ]
    }
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("deck API", () => {
  it("maps representative card and color identity deck summary metadata", async () => {
    const representativeCard = {
      id: "card-1",
      name: "Lightning Bolt",
      set: {
        id: "set-1",
        code: "m10",
        name: "Magic 2010",
        released_at: "2009-07-17"
      },
      collector_number: "146",
      rarity: "common",
      mana_cost: "{R}",
      cmc: "1",
      type_line: "Instant",
      oracle_text: "Lightning Bolt deals 3 damage to any target.",
      image_uris: {
        small: "https://cards.example.test/lightning-bolt-small.jpg"
      }
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          decks: [
            {
              id: "deck-1",
              name: "Profile Burn",
              minimum_legal_card_count: 60,
              card_count: 2,
              position: 0,
              representative_card: representativeCard,
              color_identity: ["R"],
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          decks: [
            {
              id: "season-deck-1",
              season_id: "season-1",
              owner_user_id: "user-1",
              name: "Season Main",
              minimum_legal_card_count: 40,
              max_copies_per_card: 2,
              card_count: 2,
              position: 0,
              representative_card: representativeCard,
              color_identity: ["R"],
              created_at: "2026-06-05T12:00:00Z",
              updated_at: "2026-06-05T12:00:00Z"
            }
          ]
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profileDeck = (await loadProfileDecks())[0];
    const seasonDeck = (await loadSeasonDecks("season-1", "user-1"))[0];

    expect(profileDeck?.representativeCard?.id).toBe("card-1");
    expect(profileDeck?.colorIdentity).toEqual(["R"]);
    // No chosen cover in the response: the default cover shows.
    expect(profileDeck?.coverCardPrintingId).toBeNull();
    expect(seasonDeck?.representativeCard?.name).toBe("Lightning Bolt");
    expect(seasonDeck?.colorIdentity).toEqual(["R"]);
    // Responses without the fields map to no key cards and no curve.
    expect(profileDeck?.keyCards).toEqual([]);
    expect(profileDeck?.manaCurve).toEqual([]);
  });

  it("maps deck summary key cards and mana curve", async () => {
    const keyCard = {
      id: "card-2",
      name: "Shivan Dragon",
      set: { id: "set-1", code: "m10", name: "Magic 2010", released_at: null },
      collector_number: "155",
      rarity: "rare",
      mana_cost: "{4}{R}{R}",
      cmc: "6",
      type_line: "Creature - Dragon",
      oracle_text: null,
      image_uris: { normal: "https://cards.example.test/shivan.jpg" }
    };
    const summary = {
      id: "deck-1",
      name: "Dragons",
      minimum_legal_card_count: 60,
      card_count: 2,
      position: 0,
      representative_card: keyCard,
      color_identity: ["R"],
      key_cards: [keyCard],
      mana_curve: [0, 1, 0, 0, 0, 0, 1, 0],
      created_at: "2026-06-05T12:00:00Z",
      updated_at: "2026-06-05T12:00:00Z"
    };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ decks: [summary] }))
      .mockResolvedValueOnce(
        jsonResponse({ decks: [{ ...summary, season_id: "season-1", owner_user_id: "user-1", max_copies_per_card: null }] })
      ) as unknown as typeof fetch;

    const profileDeck = (await loadProfileDecks())[0];
    const seasonDeck = (await loadSeasonDecks("season-1", "user-1"))[0];

    expect(profileDeck?.keyCards.map((card) => card.name)).toEqual(["Shivan Dragon"]);
    expect(profileDeck?.manaCurve).toEqual([0, 1, 0, 0, 0, 0, 1, 0]);
    expect(seasonDeck?.keyCards[0]?.imageUris).toEqual({ normal: "https://cards.example.test/shivan.jpg" });
    expect(seasonDeck?.manaCurve).toEqual([0, 1, 0, 0, 0, 0, 1, 0]);
  });

  // The API sends a card's mana value as a decimal string.
  it.each([
    { cmc: "3", expected: 3 },
    { cmc: "2.0", expected: 2 },
    { cmc: 4, expected: 4 },
    { cmc: null, expected: null },
    { cmc: "", expected: null },
    { cmc: " ", expected: null },
    { cmc: "X", expected: null }
  ])("reads a deck card's mana value $cmc as $expected", async ({ cmc, expected }) => {
    const detail = profileDeckDetailEnvelope() as { deck: { groups: [{ representative_card: { cmc: unknown } }] } };
    detail.deck.groups[0].representative_card.cmc = cmc;
    globalThis.fetch = vi.fn().mockResolvedValueOnce(jsonResponse(detail)) as unknown as typeof fetch;

    const deck = await loadProfileDeck("deck-1");

    expect(deck.groups[0]?.representativeCard.cmc).toBe(expected);
  });

  it("maps season deck match stats and treats missing stats as no matches", async () => {
    const stats = {
      matches_played: 3,
      match_wins: 2,
      match_losses: 1,
      game_wins: 4,
      game_losses: 3,
      match_win_rate: "67%",
      game_win_rate: "57%",
      last_played_at: "2026-06-27T20:00:00Z"
    };
    const seasonDecks = seasonDeckListEnvelope() as { decks: Record<string, unknown>[] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ decks: [{ ...seasonDecks.decks[0], stats }, seasonDecks.decks[0]] })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          deck: {
            ...(seasonDeckDetailEnvelope() as { deck: Record<string, unknown> }).deck,
            stats
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const [playedDeck, newDeck] = await loadSeasonDecks("season-1", "user-1");
    const detail = await loadSeasonDeck("season-1", "user-1", "season-deck-1");

    const expectedStats = {
      matchesPlayed: 3,
      matchWins: 2,
      matchLosses: 1,
      gameWins: 4,
      gameLosses: 3,
      matchWinRate: "67%",
      gameWinRate: "57%",
      lastPlayedAt: "2026-06-27T20:00:00Z"
    };
    expect(playedDeck?.stats).toEqual(expectedStats);
    expect(detail.stats).toEqual(expectedStats);
    expect(newDeck?.stats).toEqual({
      matchesPlayed: 0,
      matchWins: 0,
      matchLosses: 0,
      gameWins: 0,
      gameLosses: 0,
      matchWinRate: null,
      gameWinRate: null,
      lastPlayedAt: null
    });
  });

  it("loads the decks holding a card and its season record by card name", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ decks: [{ id: "deck-1", name: "Profile Burn", copy_count: 3 }] }))
      .mockResolvedValueOnce(
        jsonResponse({
          decks: [{ id: "season-deck-1", name: "Season Burn", copy_count: 2 }],
          record: {
            matches_played: 2,
            match_wins: 1,
            match_losses: 1,
            game_wins: 2,
            game_losses: 3,
            match_win_rate: "50%",
            game_win_rate: "40%",
            last_played_at: "2026-07-11T20:00:00Z"
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profileUsage = await loadProfileDeckCardUsage("Fire // Ice");
    const seasonUsage = await loadSeasonCardUsage("season 1", "Fire // Ice");

    expect(profileUsage).toEqual([{ deckId: "deck-1", name: "Profile Burn", copyCount: 3 }]);
    expect(seasonUsage).toEqual({
      decks: [{ deckId: "season-deck-1", name: "Season Burn", copyCount: 2 }],
      record: {
        matchesPlayed: 2,
        matchWins: 1,
        matchLosses: 1,
        gameWins: 2,
        gameLosses: 3,
        matchWinRate: "50%",
        gameWinRate: "40%",
        lastPlayedAt: "2026-07-11T20:00:00Z"
      }
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/profile/me/decks/card-usage?name=Fire+%2F%2F+Ice",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season%201/card-usage?name=Fire+%2F%2F+Ice",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("loads and mutates current-user profile decks through the profile deck endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(profileDeckListEnvelope()))
      .mockResolvedValueOnce(jsonResponse(profileDeckEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(jsonResponse(profileDeckDetailEnvelope()))
      .mockResolvedValueOnce(jsonResponse(profileDeckDetailEnvelope()))
      .mockResolvedValueOnce(jsonResponse(profileDeckListEnvelope()))
      .mockResolvedValueOnce(jsonResponse(profileDeckEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const decks = await loadProfileDecks();
    const created = await createProfileDeck({
      minimumLegalCardCount: 60,
      name: "Profile Burn"
    });
    const detail = await loadProfileDeck("deck-1");
    const saved = await saveProfileDeckCards(
      "deck-1",
      [{ cardPrintingId: "card-1" }, { cardPrintingId: "card-2", selectedCardId: "selected-2" }],
      detail.version
    );
    const reordered = await reorderProfileDecks(["deck-1"]);
    const copied = await copyProfileDeck("deck-1");
    await deleteProfileDeck("deck-1");

    expect(decks[0]?.name).toBe("Profile Burn");
    expect(created.name).toBe("Profile Burn");
    expect(detail.groups[0]?.selectedCards[0]?.selectedCardId).toBe("selected-1");
    expect(detail.groups[0]?.selectedCards[0]?.card.set.iconSvgUri).toBe("https://svgs.scryfall.io/sets/m10.svg");
    expect(detail.groups[0]?.selectedCards[0]?.card.set).toMatchObject({ groupCode: "m10", groupName: "Magic 2010" });
    // A set without the fields normalizes to no icon and no group.
    expect(detail.groups[0]?.representativeCard.set.iconSvgUri).toBeNull();
    expect(detail.groups[0]?.representativeCard.set.groupCode).toBeNull();
    expect(saved).toMatchObject({ hasOwnershipWarnings: true, version: "profile-version" });
    expect(reordered[0]?.cardCount).toBe(2);
    expect(copied.name).toBe("Profile Burn");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/profile/me/decks",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/profile/me/decks",
      expect.objectContaining({
        body: JSON.stringify({
          minimum_legal_card_count: 60,
          name: "Profile Burn"
        }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/profile/me/decks/deck-1/cards",
      expect.objectContaining({
        body: JSON.stringify({
          cards: [
            { card_printing_id: "card-1" },
            { card_printing_id: "card-2", selected_card_id: "selected-2" }
          ],
          version: "profile-version"
        }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/profile/me/decks/reorder",
      expect.objectContaining({
        body: JSON.stringify({ deck_ids: ["deck-1"] }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/profile/me/decks/deck-1/copy",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/api/v1/profile/me/decks/deck-1",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("creates a Collection from sets and maps its size, sets and value (#283)", async () => {
    const collection = {
      id: "collection-1",
      name: "Mirage Set",
      minimum_legal_card_count: null,
      is_collection: true,
      card_count: 7,
      position: 1,
      created_at: "2026-12-09T12:00:00Z",
      updated_at: "2026-12-09T12:00:00Z"
    };
    const set = {
      id: "set-mir",
      code: "mir",
      name: "Mirage",
      released_at: "1996-10-08",
      icon_svg_uri: null,
      group_code: "mir",
      group_name: "Mirage"
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ deck: collection }, { status: 201 }))
      .mockResolvedValueOnce(
        jsonResponse({
          deck: {
            ...collection,
            has_ownership_warnings: false,
            version: "collection-version",
            groups: [],
            collection: {
              sets: [
                { set, owned_printing_count: 2, card_count: 350 },
                { set: { ...set, id: "set-pmir", code: "pmir", name: "Mirage Promos" }, owned_printing_count: 1, card_count: null }
              ],
              price_currency: "eur",
              value: "12.50",
              unpriced_card_count: 3,
              prices_synced_at: "2026-12-08T03:00:00Z"
            }
          }
        })
      )
      .mockResolvedValueOnce(jsonResponse(profileDeckDetailEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const created = await createProfileDeck({ collectionSetIds: ["set-mir", "set-pmir"], name: "Mirage Set" });
    const detail = await loadProfileDeck("collection-1");
    const deck = await loadProfileDeck("deck-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/profile/me/decks",
      expect.objectContaining({
        body: JSON.stringify({ is_collection: true, name: "Mirage Set", set_ids: ["set-mir", "set-pmir"] }),
        method: "POST"
      })
    );
    expect(created).toMatchObject({ cardCount: 7, isCollection: true, minimumLegalCardCount: null });
    expect(detail.collection).toEqual({
      sets: [
        { cardCount: 350, ownedPrintingCount: 2, set: expect.objectContaining({ code: "mir", name: "Mirage" }) },
        { cardCount: null, ownedPrintingCount: 1, set: expect.objectContaining({ code: "pmir", name: "Mirage Promos" }) }
      ],
      priceCurrency: "eur",
      value: "12.50",
      unpricedCardCount: 3,
      pricesSyncedAt: "2026-12-08T03:00:00Z"
    });
    // A deck is not a Collection; an older response without the flag reads as a deck.
    expect(deck).toMatchObject({ collection: null, isCollection: false, minimumLegalCardCount: 60 });
  });

  it("loads and mutates season decks through season-scoped deck endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(seasonDeckListEnvelope()))
      .mockResolvedValueOnce(jsonResponse(seasonDeckEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(jsonResponse(seasonDeckDetailEnvelope()))
      .mockResolvedValueOnce(jsonResponse(seasonDeckDetailEnvelope()))
      .mockResolvedValueOnce(jsonResponse(seasonDeckListEnvelope()))
      .mockResolvedValueOnce(jsonResponse(seasonDeckEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(jsonResponse(profileDeckEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const decks = await loadSeasonDecks("season-1", "user-1");
    const created = await createSeasonDeck("season-1", { name: "Season Main" });
    const detail = await loadSeasonDeck("season-1", "user-1", "season-deck-1");
    const saved = await saveSeasonDeckCards(
      "season-1",
      "season-deck-1",
      [{ cardPrintingId: "card-1" }],
      detail.version
    );
    const reordered = await reorderSeasonDecks("season-1", ["season-deck-1"]);
    const copied = await copySeasonDeck("season-1", "season-deck-1");
    const exported = await exportSeasonDeckToProfile("season-1", "season-deck-1");
    await deleteSeasonDeck("season-1", "season-deck-1");

    expect(decks[0]?.name).toBe("Season Main");
    expect(created.name).toBe("Season Main");
    expect(detail.minimumSizeShortfall).toBe(37);
    expect(saved).toMatchObject({ hasCopyLimitWarnings: true, version: "season-version" });
    expect(reordered[0]?.ownerUserId).toBe("user-1");
    expect(copied.name).toBe("Season Main");
    expect(exported.name).toBe("Profile Burn");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/decks/user-1",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/decks",
      expect.objectContaining({
        body: JSON.stringify({ name: "Season Main" }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons/season-1/decks/season-deck-1/cards",
      expect.objectContaining({
        body: JSON.stringify({
          cards: [{ card_printing_id: "card-1" }],
          version: "season-version"
        }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/seasons/season-1/decks/reorder",
      expect.objectContaining({
        body: JSON.stringify({ deck_ids: ["season-deck-1"] }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/season-1/decks/season-deck-1/copy",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/api/v1/seasons/season-1/decks/season-deck-1/export",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      "/api/v1/seasons/season-1/decks/season-deck-1",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("renames profile and season decks, and a taken name rejects with the server's error (#466)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(profileDeckEnvelope()))
      .mockResolvedValueOnce(jsonResponse(seasonDeckEnvelope()))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: "season_deck_name_exists", message: "Deck name already exists." } },
          { status: 422 }
        )
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profileDeck = await renameProfileDeck("deck-1", "Profile Burn");
    const seasonDeck = await renameSeasonDeck("season-1", "season-deck-1", "Season Main");

    expect(profileDeck.name).toBe("Profile Burn");
    expect(seasonDeck.name).toBe("Season Main");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/profile/me/decks/deck-1",
      expect.objectContaining({ body: JSON.stringify({ name: "Profile Burn" }), method: "PATCH" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/decks/season-deck-1",
      expect.objectContaining({ body: JSON.stringify({ name: "Season Main" }), method: "PATCH" })
    );
    await expect(renameSeasonDeck("season-1", "season-deck-1", "Season Main")).rejects.toMatchObject({
      status: 422,
      error: { code: "season_deck_name_exists", message: "Deck name already exists." }
    });
  });

  it.each([
    { code: "profile_deck_stale", save: () => saveProfileDeckCards("deck-1", [], "old-version") },
    { code: "season_deck_stale", save: () => saveSeasonDeckCards("season-1", "season-deck-1", [], "old-version") }
  ])("rejects a save the server refuses as $code with its reason (#810)", async ({ code, save }) => {
    const message = "This deck changed since you opened it. Reload it, then make your changes again.";
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: { code, message } }, { status: 409 })) as unknown as typeof fetch;

    await expect(save()).rejects.toMatchObject({ error: { code }, status: 409, userMessage: message });
  });

  it("chooses and clears profile and season deck covers, and maps the chosen cover (#467)", async () => {
    const withCover = (envelope: unknown, cover: string | null) => {
      const { deck } = envelope as { deck: Record<string, unknown> };
      return { deck: { ...deck, cover_card_printing_id: cover } };
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(withCover(profileDeckEnvelope(), "card-zap")))
      .mockResolvedValueOnce(jsonResponse(withCover(seasonDeckEnvelope(), null)))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: "cover_card_not_in_deck", message: "That card is not in this deck." } },
          { status: 422 }
        )
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profileDeck = await setProfileDeckCover("deck-1", "card-zap");
    const seasonDeck = await setSeasonDeckCover("season-1", "season-deck-1", null);

    expect(profileDeck.coverCardPrintingId).toBe("card-zap");
    expect(seasonDeck.coverCardPrintingId).toBeNull();
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/profile/me/decks/deck-1",
      expect.objectContaining({ body: JSON.stringify({ cover_card_printing_id: "card-zap" }), method: "PATCH" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/decks/season-deck-1",
      expect.objectContaining({ body: JSON.stringify({ cover_card_printing_id: null }), method: "PATCH" })
    );
    await expect(setProfileDeckCover("deck-1", "card-elsewhere")).rejects.toMatchObject({
      status: 422,
      error: { code: "cover_card_not_in_deck" }
    });
  });
});

// The builder takes a deck's detail as its full card list, and its save replaces the deck with that list (#427).
describe("incomplete deck details (#427)", () => {
  type DeckBody = Record<string, unknown> & {
    card_count: number;
    groups: Array<Record<string, unknown> & { selected_cards: unknown[] }>;
  };

  const DECK_KINDS = [
    { kind: "profile", envelope: profileDeckDetailEnvelope, load: () => loadProfileDeck("deck-1") },
    {
      kind: "season",
      envelope: seasonDeckDetailEnvelope,
      load: () => loadSeasonDeck("season-1", "user-1", "season-deck-1")
    }
  ];

  const INCOMPLETE_ANSWERS: Array<{ answer: string; change: (deck: DeckBody) => unknown }> = [
    { answer: "no groups", change: (deck) => Reflect.deleteProperty(deck, "groups") },
    { answer: "groups that are no list", change: (deck) => Object.assign(deck, { groups: {} }) },
    { answer: "a group without selected cards", change: (deck) => Reflect.deleteProperty(deck.groups[0]!, "selected_cards") },
    { answer: "selected cards that are no list", change: (deck) => Object.assign(deck.groups[0]!, { selected_cards: null }) },
    {
      answer: "a group with fewer cards than its total",
      change: (deck) => {
        deck.groups[0]!.selected_cards.pop();
        deck.card_count -= 1;
      }
    },
    { answer: "groups that add up to less than the deck's card count", change: (deck) => (deck.card_count += 1) },
    { answer: "an empty list for a deck with cards", change: (deck) => (deck.groups = []) },
    { answer: "no version", change: (deck) => Reflect.deleteProperty(deck, "version") }
  ];

  function answerWith(envelope: () => unknown, change: (deck: DeckBody) => unknown) {
    const body = envelope() as { deck: DeckBody };
    change(body.deck);
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(body)) as unknown as typeof fetch;
  }

  it.each(DECK_KINDS.flatMap((deckKind) => INCOMPLETE_ANSWERS.map((incomplete) => ({ ...deckKind, ...incomplete }))))(
    "refuses a $kind deck answered with $answer",
    async ({ change, envelope, load }) => {
      answerWith(envelope, change);

      await expect(load()).rejects.toThrow("Invalid deck response.");
    }
  );

  it.each(DECK_KINDS)("loads a truly empty $kind deck", async ({ envelope, load }) => {
    answerWith(envelope, (deck) => Object.assign(deck, { card_count: 0, groups: [] }));

    await expect(load()).resolves.toMatchObject({ cardCount: 0, groups: [] });
  });

  // A Collection's count is its Vault cards, which are never listed as deck cards (#283).
  it("loads a Collection whose count differs from its groups, but not one without groups", async () => {
    const asCollection = (deck: DeckBody) =>
      Object.assign(deck, { is_collection: true, minimum_legal_card_count: null, card_count: 7, groups: [] });
    answerWith(profileDeckDetailEnvelope, asCollection);
    await expect(loadProfileDeck("deck-1")).resolves.toMatchObject({ cardCount: 7, groups: [], isCollection: true });

    answerWith(profileDeckDetailEnvelope, (deck) => Reflect.deleteProperty(asCollection(deck), "groups"));
    await expect(loadProfileDeck("deck-1")).rejects.toThrow("Invalid deck response.");
  });
});

describe("deck ownership checks", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function checkResponse(): unknown {
    const detail = (seasonDeckDetailEnvelope() as { deck: Record<string, unknown> }).deck;
    return {
      has_ownership_warnings: true,
      has_copy_limit_warnings: true,
      groups: detail.groups
    };
  }

  it.each([
    {
      check: () => checkProfileDeckOwnership([{ cardPrintingId: "card-1", quantity: 3 }]),
      path: "/api/v1/profile/me/decks/ownership-check"
    },
    {
      check: () => checkSeasonDeckOwnership("season-1", [{ cardPrintingId: "card-1", quantity: 3 }]),
      path: "/api/v1/seasons/season-1/decks/ownership-check"
    }
  ])("posts the draft's printings and copies to $path and reads the server's groups", async ({ check, path }) => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(checkResponse()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const answer = await check();

    expect(fetchMock).toHaveBeenCalledWith(
      path,
      expect.objectContaining({
        body: JSON.stringify({ cards: [{ card_printing_id: "card-1", quantity: 3 }] }),
        method: "POST"
      })
    );
    expect(answer.hasOwnershipWarnings).toBe(true);
    expect(answer.hasCopyLimitWarnings).toBe(true);
    expect(answer.groups).toHaveLength(1);
    expect(answer.groups[0]).toMatchObject({
      name: "Helpful Hunter",
      representativeCard: { id: "card-1" },
      totalQuantity: 3,
      ownedQuantity: 2,
      uncoveredQuantity: 1,
      hasOwnershipWarning: true,
      allowedQuantity: 1,
      excessQuantity: 2,
      hasCopyLimitWarning: true
    });
  });
});
