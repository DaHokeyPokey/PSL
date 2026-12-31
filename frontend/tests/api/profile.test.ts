import { afterEach, describe, expect, it, vi } from "vitest";

import {
  loadProfile,
  loadProfileSeason,
  loadProfileSeasonDecks,
  loadProfileVault,
  removeProfileAvatar,
  saveProfileVault,
  updateProfile,
  uploadProfileAvatar
} from "../../src/api/profile";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function profileEnvelope({
  avatarUrl = null,
  priceCurrency = "usd",
  selectedTitle = null,
  timezone = null,
  username = "planeswalker"
}: {
  avatarUrl?: string | null;
  priceCurrency?: unknown;
  selectedTitle?: { id: string; name: string } | null;
  timezone?: string | null;
  username?: string;
} = {}): unknown {
  return {
    profile: {
      id: "user-1",
      username,
      display_name: "Planeswalker",
      avatar_url: avatarUrl,
      timezone,
      price_currency: priceCurrency,
      selected_title: selectedTitle,
      available_titles: [
        { id: "title-1", name: "League Champion" },
        { id: "title-2", name: "Draft Master" }
      ],
      current_season: {
        state: "current",
        season_id: "season-1",
        season_name: "League Season Alpha",
        allowed_set: { id: "set-1", code: "fdn", name: "Foundations" },
        allowed_set_display: "Foundations (FDN)",
        start_date: "2026-06-03",
        deck_size: 45,
        participant_limit: 13,
        current_record: "7-2",
        current_standing: "2nd of 13",
        current_win_rate: "78%",
        packs_remaining: "1",
        opponent: {
          user_id: "user-2",
          username: "embermage",
          display_name: "Ember Mage",
          match_id: "match-1"
        },
        message: null
      },
      league_stats: {
        career_wins: 42,
        career_losses: 28,
        career_win_rate: "60%",
        most_wins_in_a_season: 9,
        best_regular_season_finish: "1st of 12",
        longest_win_streak: 5
      },
      playoff_stats: {
        appearances: 4,
        wins: 7,
        losses: 3,
        win_rate: "70%",
        championships: 2,
        best_playoff_finish: "Champion"
      },
      vault_summary: {
        cards_available: 127,
        unique_printings: 53,
        cards_available_display: "127 (53)",
        decks_created: 3,
        total_vault_value_display: "Not available"
      }
    }
  };
}

function profileVaultEnvelope(personalQuantity = 2, seasonFloorQuantity = 1, finish = "foil"): unknown {
  return {
    vault: {
      owner: {
        id: "user-1",
        username: "planeswalker",
        display_name: "Planeswalker"
      },
      items: [
        {
          id: "profile-entry-1",
          owner_user_id: "user-1",
          card: {
            id: "card-1",
            name: "Helpful Hunter",
            set: {
              id: "set-1",
              code: "fdn",
              name: "Foundations",
              released_at: "2024-11-15",
              icon_svg_uri: "https://svgs.scryfall.io/sets/fdn.svg",
              group_code: "fdn",
              group_name: "Foundations"
            },
            collector_number: "16",
            rarity: "common",
            mana_cost: "{1}{W}",
            cmc: "2",
            type_line: "Creature - Cat",
            oracle_text: "When Helpful Hunter enters, gain 1 life.",
            image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" },
            finishes: ["nonfoil", "foil"]
          },
          finish,
          personal_quantity: personalQuantity,
          season_floor_quantity: seasonFloorQuantity,
          total_quantity: personalQuantity + seasonFloorQuantity,
          updated_at: "2026-06-04T12:00:00Z",
          season_holds: [{ season_id: "season-1", season_name: "Season Alpha", quantity: seasonFloorQuantity }]
        }
      ],
      vault_version: `vault-${personalQuantity}-${seasonFloorQuantity}`
    }
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("profile API", () => {
  it("loads /profile/me and normalizes the profile resource", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(profileEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profile = await loadProfile();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ Accept: "application/json" })
      })
    );
    expect(profile).toMatchObject({
      username: "planeswalker",
      avatarUrl: null,
      currentSeason: {
        currentRecord: "7-2",
        currentStanding: "2nd of 13",
        currentWinRate: "78%",
        deckSize: 45,
        opponent: {
          displayName: "Ember Mage",
          matchId: "match-1",
          username: "embermage"
        },
        seasonName: "League Season Alpha",
        state: "current"
      },
      leagueStats: {
        bestRegularSeasonFinish: "1st of 12",
        careerWinRate: "60%",
        mostWinsInASeason: 9
      },
      playoffStats: {
        appearances: 4,
        championships: 2,
        winRate: "70%"
      },
      selectedTitle: null,
      vaultSummary: {
        cardsAvailableDisplay: "127 (53)",
        decksCreated: 3,
        totalVaultValueDisplay: "Not available"
      }
    });
  });

  it("reads whether the player has a bye this week", async () => {
    const envelope = profileEnvelope() as { profile: { current_season: Record<string, unknown> } };
    Object.assign(envelope.profile.current_season, { opponent: null, has_bye: true });
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    const profile = await loadProfile();

    expect(profile.currentSeason).toMatchObject({ hasBye: true, opponent: null });
  });

  it("normalizes the current season's matches, streak, trend, deck and pool progress", async () => {
    const stats = {
      matches_played: 2,
      match_wins: 1,
      match_losses: 1,
      game_wins: 3,
      game_losses: 2,
      match_win_rate: "50%",
      game_win_rate: "60%",
      last_played_at: null
    };
    const envelope = profileEnvelope() as { profile: { current_season: Record<string, unknown> } };
    Object.assign(envelope.profile.current_season, {
      season_progress: {
        matches: [
          {
            match_id: "match-1",
            round_label: "Week 1",
            is_playoff: false,
            is_bye: false,
            opponent_display_name: "Ember Mage",
            result: "L",
            is_forfeit: false,
            game_wins: 1,
            game_losses: 2,
            deck_name: "Izzet Tempo",
            // Renamed since (#466).
            current_deck_name: "Izzet Control"
          },
          {
            match_id: "match-2",
            round_label: "Week 2",
            is_playoff: false,
            is_bye: true,
            opponent_display_name: null,
            result: null,
            is_forfeit: false,
            game_wins: null,
            game_losses: null,
            deck_name: null,
            current_deck_name: null
          }
        ],
        current_streak_result: "L",
        current_streak: 1,
        best_win_streak: 3,
        trend: [
          {
            round_label: "Week 1",
            is_playoff: false,
            match_wins: 0,
            match_losses: 1,
            match_win_rate: "0%",
            game_wins: 1,
            game_losses: 2,
            is_forfeit: false
          }
        ],
        record: stats,
        current_deck: { deck_id: "deck-1", name: "Izzet Tempo", stats },
        pool_progress: { owned_card_names: 120, total_card_names: 281 }
      }
    });
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    const profile = await loadProfile();

    const normalizedStats = {
      matchesPlayed: 2,
      matchWins: 1,
      matchLosses: 1,
      gameWins: 3,
      gameLosses: 2,
      matchWinRate: "50%",
      gameWinRate: "60%",
      lastPlayedAt: null
    };
    expect(profile.currentSeason.seasonProgress).toEqual({
      matches: [
        {
          matchId: "match-1",
          roundLabel: "Week 1",
          isPlayoff: false,
          isBye: false,
          opponentDisplayName: "Ember Mage",
          result: "L",
          isForfeit: false,
          gameWins: 1,
          gameLosses: 2,
          deckName: "Izzet Tempo",
          currentDeckName: "Izzet Control"
        },
        {
          matchId: "match-2",
          roundLabel: "Week 2",
          isPlayoff: false,
          isBye: true,
          opponentDisplayName: null,
          result: null,
          isForfeit: false,
          gameWins: null,
          gameLosses: null,
          deckName: null,
          currentDeckName: null
        }
      ],
      currentStreakResult: "L",
      currentStreak: 1,
      bestWinStreak: 3,
      trend: [
        {
          roundLabel: "Week 1",
          isPlayoff: false,
          matchWins: 0,
          matchLosses: 1,
          matchWinRate: "0%",
          gameWins: 1,
          gameLosses: 2,
          isForfeit: false
        }
      ],
      record: normalizedStats,
      currentDeck: { deckId: "deck-1", name: "Izzet Tempo", stats: normalizedStats },
      poolProgress: { ownedCardNames: 120, totalCardNames: 281 }
    });
  });

  // Home names the season that runs while the player waits for the next one (#791, D-228).
  it("reads the running season's name for a player who joined only the next season, and none otherwise", async () => {
    const envelope = profileEnvelope() as { profile: { current_season: Record<string, unknown> } };
    Object.assign(envelope.profile.current_season, { state: "upcoming", running_season_name: "Season 4" });
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    expect((await loadProfile()).currentSeason.runningSeasonName).toBe("Season 4");

    globalThis.fetch = vi.fn(async () => jsonResponse(profileEnvelope())) as unknown as typeof fetch;
    expect((await loadProfile()).currentSeason.runningSeasonName).toBeNull();
  });

  // The Season tab's strips (#707): the packs as numbers for the meter, and the player limit.
  it("reads the pack counts as numbers beside the preformatted Packs remaining", async () => {
    const envelope = profileEnvelope() as { profile: { current_season: Record<string, unknown> } };
    Object.assign(envelope.profile.current_season, {
      participant_limit: 9,
      remaining_packs: 7,
      remaining_cards: 104,
      season_pack_count: 15
    });
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    expect((await loadProfile()).currentSeason).toMatchObject({
      participantLimit: 9,
      remainingPacks: 7,
      remainingCards: 104,
      seasonPackCount: 15
    });

    globalThis.fetch = vi.fn(async () => jsonResponse(profileEnvelope())) as unknown as typeof fetch;
    expect((await loadProfile()).currentSeason).toMatchObject({
      remainingPacks: null,
      remainingCards: null,
      seasonPackCount: null
    });
  });

  it("loads one of the player's seasons for the Season tab (#707)", async () => {
    const stats = {
      matches_played: 10,
      match_wins: 7,
      match_losses: 3,
      game_wins: 14,
      game_losses: 9,
      match_win_rate: "70%",
      game_win_rate: "61%",
      last_played_at: "2026-10-24T20:00:00Z"
    };
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        season: {
          season_id: "season-3",
          season_name: "Season 3",
          allowed_set: { id: "set-dsk", code: "dsk", name: "Duskmourn" },
          allowed_set_display: "Duskmourn (DSK)",
          final_standing: "2nd of 9",
          playoff_result: "Runner-up",
          pool_cards: 224,
          season_pack_count: 15,
          season_progress: {
            matches: [],
            current_streak_result: "L",
            current_streak: 1,
            best_win_streak: 4,
            trend: [],
            record: stats,
            current_deck: null,
            pool_progress: null
          },
          decks_used: [
            {
              deck_id: "deck-night",
              season_id: "season-3",
              season_name: "Season 3",
              name: "Night Shift (week 2 build)",
              played_as: "Selesnya go-wide",
              representative_card: { name: "Lightning Bolt", image_uris: { art_crop: "https://img/art.jpg" } },
              stats,
              matches: [
                {
                  match_id: "match-1",
                  week_number: 1,
                  is_playoff: false,
                  opponent_display_name: "Crusher",
                  won: true,
                  game_wins: 2,
                  game_losses: 0,
                  played_at: "2026-09-12T20:00:00Z"
                }
              ]
            }
          ]
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const season = await loadProfileSeason("season 3");

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/profile/me/seasons/season%203", expect.anything());
    expect(season).toMatchObject({
      seasonId: "season-3",
      seasonName: "Season 3",
      allowedSetDisplay: "Duskmourn (DSK)",
      finalStanding: "2nd of 9",
      playoffResult: "Runner-up",
      poolCards: 224,
      seasonPackCount: 15,
      seasonProgress: { bestWinStreak: 4, currentStreak: 1 }
    });
    expect(season.decksUsed).toEqual([
      {
        deckId: "deck-night",
        seasonId: "season-3",
        seasonName: "Season 3",
        name: "Night Shift (week 2 build)",
        playedAs: "Selesnya go-wide",
        representativeCard: { name: "Lightning Bolt", imageUris: { art_crop: "https://img/art.jpg" } },
        stats: {
          matchesPlayed: 10,
          matchWins: 7,
          matchLosses: 3,
          gameWins: 14,
          gameLosses: 9,
          matchWinRate: "70%",
          gameWinRate: "61%",
          lastPlayedAt: "2026-10-24T20:00:00Z"
        },
        matches: [
          {
            matchId: "match-1",
            weekNumber: 1,
            isPlayoff: false,
            opponentDisplayName: "Crusher",
            won: true,
            gameWins: 2,
            gameLosses: 0,
            playedAt: "2026-09-12T20:00:00Z"
          }
        ]
      }
    ]);
  });

  it("loads every season deck with matches for the Decks tab, a deleted one without an id (#707)", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        decks: [
          {
            deck_id: null,
            season_id: "season-1",
            season_name: "Season 1",
            name: "Boros Aggro",
            played_as: null,
            representative_card: null,
            stats: {
              matches_played: 1,
              match_wins: 1,
              match_losses: 0,
              game_wins: 2,
              game_losses: 0,
              match_win_rate: "100%",
              game_win_rate: "100%",
              last_played_at: "2026-04-02T20:00:00Z"
            },
            matches: []
          }
        ]
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const decks = await loadProfileSeasonDecks();

    expect(fetchMock).toHaveBeenCalledWith("/api/v1/profile/me/season-decks", expect.anything());
    expect(decks).toMatchObject([
      { deckId: null, seasonName: "Season 1", name: "Boros Aggro", playedAs: null, representativeCard: null }
    ]);
  });

  it("reads no season progress for a season the player does not play", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse(profileEnvelope())) as unknown as typeof fetch;

    const profile = await loadProfile();

    expect(profile.currentSeason.seasonProgress).toBeNull();
  });

  it("normalizes the dashboard's streak, matches, history, insights and deck spotlight", async () => {
    const envelope = profileEnvelope() as { profile: Record<string, unknown> };
    Object.assign(envelope.profile, {
      streak: {
        recent_results: ["L", "W", "W"],
        current_streak_result: "W",
        current_streak: 2,
        best_win_streak: 2,
        worst_losing_streak: 1
      },
      recent_matches: [
        {
          match_id: "match-1",
          season_id: "season-1",
          season_name: "League Season Alpha",
          round_label: "Week 3",
          is_playoff: false,
          opponent_display_name: "Ember Mage",
          won: true,
          is_forfeit: false,
          game_wins: 2,
          game_losses: 1,
          deck_name: "Izzet Tempo",
          current_deck_name: "Izzet Control"
        }
      ],
      season_history: [
        {
          season_id: "season-1",
          season_name: "League Season Alpha",
          set_name: "Foundations",
          set_code: "fdn",
          finish: "2nd of 13",
          match_wins: 7,
          match_losses: 2,
          game_wins: 15,
          game_losses: 6,
          match_win_rate: "78%",
          game_win_rate: "71%",
          playoff_result: "Champion"
        }
      ],
      league_insights: {
        most_played_color: "U",
        most_played_color_matches: 6,
        toughest_opponent: { user_id: "user-2", display_name: "Ember Mage", wins: 1, losses: 2 },
        sweep_rate: "44%",
        sweeps: 4,
        sweep_matches: 9
      },
      deck_spotlight: {
        deck_id: "deck-1",
        season_id: "season-1",
        season_name: "League Season Alpha",
        name: "Izzet Tempo",
        representative_card: {
          id: "card-1",
          name: "Counterspell",
          image_uris: { normal: "https://cards.scryfall.io/normal/front/counterspell.jpg" }
        },
        color_identity: ["U", "R"],
        stats: {
          matches_played: 9,
          match_wins: 7,
          match_losses: 2,
          game_wins: 15,
          game_losses: 6,
          match_win_rate: "78%",
          game_win_rate: "71%",
          last_played_at: "2026-06-20T20:00:00Z"
        }
      }
    });
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    const profile = await loadProfile();

    expect(profile.streak).toEqual({
      recentResults: ["L", "W", "W"],
      currentStreakResult: "W",
      currentStreak: 2,
      bestWinStreak: 2,
      worstLosingStreak: 1
    });
    expect(profile.recentMatches).toEqual([
      {
        matchId: "match-1",
        seasonId: "season-1",
        seasonName: "League Season Alpha",
        roundLabel: "Week 3",
        isPlayoff: false,
        opponentDisplayName: "Ember Mage",
        won: true,
        isForfeit: false,
        gameWins: 2,
        gameLosses: 1,
        deckName: "Izzet Tempo",
        currentDeckName: "Izzet Control"
      }
    ]);
    expect(profile.seasonHistory).toEqual([
      {
        seasonId: "season-1",
        seasonName: "League Season Alpha",
        setName: "Foundations",
        // For the Season tab's picker (#707).
        setCode: "fdn",
        finish: "2nd of 13",
        matchWins: 7,
        matchLosses: 2,
        gameWins: 15,
        gameLosses: 6,
        matchWinRate: "78%",
        gameWinRate: "71%",
        playoffResult: "Champion"
      }
    ]);
    expect(profile.leagueInsights).toEqual({
      mostPlayedColor: "U",
      mostPlayedColorMatches: 6,
      toughestOpponent: { userId: "user-2", displayName: "Ember Mage", wins: 1, losses: 2 },
      sweepRate: "44%",
      sweeps: 4,
      sweepMatches: 9
    });
    expect(profile.deckSpotlight).toEqual({
      deckId: "deck-1",
      seasonId: "season-1",
      seasonName: "League Season Alpha",
      name: "Izzet Tempo",
      representativeCard: {
        name: "Counterspell",
        imageUris: { normal: "https://cards.scryfall.io/normal/front/counterspell.jpg" }
      },
      colorIdentity: ["U", "R"],
      stats: {
        matchesPlayed: 9,
        matchWins: 7,
        matchLosses: 2,
        gameWins: 15,
        gameLosses: 6,
        matchWinRate: "78%",
        gameWinRate: "71%",
        lastPlayedAt: "2026-06-20T20:00:00Z"
      }
    });
  });

  it("reads a deleted deck's spotlight, which has no deck id (#511)", async () => {
    const envelope = profileEnvelope() as { profile: Record<string, unknown> };
    envelope.profile.deck_spotlight = {
      deck_id: null,
      season_id: "season-1",
      season_name: "League Season Alpha",
      name: "Old Burn",
      representative_card: null,
      color_identity: [],
      stats: {
        matches_played: 2,
        match_wins: 2,
        match_losses: 0,
        game_wins: 4,
        game_losses: 1,
        match_win_rate: "100%",
        game_win_rate: "80%",
        last_played_at: "2026-06-20T20:00:00Z"
      }
    };
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;

    const profile = await loadProfile();

    expect(profile.deckSpotlight).toMatchObject({ deckId: null, name: "Old Burn", representativeCard: null });
  });

  it("gives a profile without dashboard fields empty dashboard panels", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse(profileEnvelope())) as unknown as typeof fetch;

    const profile = await loadProfile();

    expect(profile.streak).toEqual({
      recentResults: [],
      currentStreakResult: null,
      currentStreak: 0,
      bestWinStreak: 0,
      worstLosingStreak: 0
    });
    expect(profile.recentMatches).toEqual([]);
    expect(profile.seasonHistory).toEqual([]);
    expect(profile.leagueInsights).toEqual({
      mostPlayedColor: null,
      mostPlayedColorMatches: 0,
      toughestOpponent: null,
      sweepRate: null,
      sweeps: 0,
      sweepMatches: 0
    });
    expect(profile.deckSpotlight).toBeNull();
  });

  it("patches profile summary fields using the backend profile contract", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        profileEnvelope({
          selectedTitle: { id: "title-2", name: "Draft Master" },
          username: "deckmaster"
        })
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profile = await updateProfile({
      selectedTitleId: "title-2",
      username: "deckmaster"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me",
      expect.objectContaining({
        credentials: "include",
        method: "PATCH"
      })
    );
    const patchCalls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>;
    const patchOptions = patchCalls[0]?.[1];
    expect(JSON.parse(String(patchOptions?.body))).toEqual({
      selected_title_id: "title-2",
      username: "deckmaster"
    });
    expect(profile.selectedTitle).toEqual({ id: "title-2", name: "Draft Master" });
    expect(profile.username).toBe("deckmaster");
  });

  it.each(["usd", "eur"] as const)("patches the price currency %s and reads the saved one back", async (currency) => {
    const fetchMock = vi.fn(async () => jsonResponse(profileEnvelope({ priceCurrency: currency })));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profile = await updateProfile({ priceCurrency: currency });

    const patchCalls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>;
    expect(JSON.parse(String(patchCalls[0]?.[1]?.body))).toEqual({ price_currency: currency });
    expect(profile.priceCurrency).toBe(currency);
  });

  it.each([undefined, null, "gbp"])("reads the price currency %s as USD, the default", async (currency) => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(profileEnvelope({ priceCurrency: currency }))
    ) as unknown as typeof fetch;

    expect((await loadProfile()).priceCurrency).toBe("usd");
  });

  it.each([
    ["America/Chicago", "America/Chicago"],
    [null, null]
  ])("patches the timezone %s and reads the saved zone back", async (timezone, saved) => {
    const fetchMock = vi.fn(async () => jsonResponse(profileEnvelope({ timezone: saved })));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profile = await updateProfile({ timezone });

    const patchCalls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>;
    // null is sent, to clear the zone; leaving timezone out of the payload leaves it alone.
    expect(JSON.parse(String(patchCalls[0]?.[1]?.body))).toEqual({ timezone });
    expect(profile.timezone).toBe(saved);
  });

  it("leaves the timezone out of a patch that does not change it", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(profileEnvelope({ timezone: "America/Chicago" })));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profile = await updateProfile({ username: "deckmaster" });

    const patchCalls = fetchMock.mock.calls as unknown as Array<[string, RequestInit | undefined]>;
    expect(JSON.parse(String(patchCalls[0]?.[1]?.body))).toEqual({ username: "deckmaster" });
    expect(profile.timezone).toBe("America/Chicago");
  });

  it("loads the current user's saved profile vault", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(profileVaultEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const vault = await loadProfileVault();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/vault",
      expect.objectContaining({
        credentials: "include",
        headers: expect.objectContaining({ Accept: "application/json" })
      })
    );
    expect(vault.owner).toEqual({
      displayName: "Planeswalker",
      id: "user-1",
      username: "planeswalker"
    });
    expect(vault.version).toBe("vault-2-1");
    expect(vault.items[0]).toMatchObject({
      id: "profile-entry-1",
      ownerUserId: "user-1",
      // One row per printing and finish, with the printing's finishes for Change finish (#577).
      finish: "foil",
      personalQuantity: 2,
      seasonFloorQuantity: 1,
      seasonHolds: [{ quantity: 1, seasonId: "season-1", seasonName: "Season Alpha" }],
      totalQuantity: 3,
      card: {
        collectorNumber: "16",
        finishes: ["nonfoil", "foil"],
        name: "Helpful Hunter",
        set: {
          code: "fdn",
          groupCode: "fdn",
          groupName: "Foundations",
          iconSvgUri: "https://svgs.scryfall.io/sets/fdn.svg",
          name: "Foundations"
        }
      }
    });
  });

  it("saves the current user's profile vault with explicit personal quantities", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(profileVaultEnvelope(3, 1)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const vault = await saveProfileVault(
      [
        {
          cardPrintingId: "card-1",
          finish: "foil",
          personalQuantity: 3
        }
      ],
      "vault-2-1"
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/vault",
      expect.objectContaining({
        body: JSON.stringify({
          items: [
            {
              card_printing_id: "card-1",
              finish: "foil",
              personal_quantity: 3
            }
          ],
          vault_version: "vault-2-1"
        }),
        credentials: "include",
        method: "PUT"
      })
    );
    expect(vault.items[0].personalQuantity).toBe(3);
    expect(vault.items[0].totalQuantity).toBe(4);
    expect(vault.version).toBe("vault-3-1");
  });

  it("uploads a raw avatar file to the profile avatar endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(profileEnvelope({ avatarUrl: "/api/v1/profile/me/avatar" }))
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const file = new File(["avatar"], "avatar.png", { type: "image/png" });
    const profile = await uploadProfileAvatar(file);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/avatar",
      expect.objectContaining({
        body: file,
        credentials: "include",
        headers: expect.objectContaining({
          Accept: "application/json",
          "Content-Type": "image/png"
        }),
        method: "PUT"
      })
    );
    expect(profile.avatarUrl).toBe("/api/v1/profile/me/avatar");
  });

  it("normalizes avatar network failures through shared API transport", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;

    const file = new File(["avatar"], "avatar.png", { type: "image/png" });

    await expect(uploadProfileAvatar(file)).rejects.toMatchObject({
      kind: "network",
      userMessage: "The request could not be completed. Please try again."
    });
  });

  it("removes the current avatar through the profile avatar delete endpoint", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(profileEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const profile = await removeProfileAvatar();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile/me/avatar",
      expect.objectContaining({
        credentials: "include",
        method: "DELETE"
      })
    );
    expect(profile.avatarUrl).toBeNull();
  });
});

describe("Vault answers missing a required field (#950)", () => {
  function answerWith(change: (vault: Record<string, unknown>) => void): void {
    const envelope = profileVaultEnvelope() as Record<string, Record<string, unknown>>;
    change(envelope.vault);
    globalThis.fetch = vi.fn(async () => jsonResponse(envelope)) as unknown as typeof fetch;
  }

  const firstItem = (vault: Record<string, unknown>) => (vault.items as Record<string, unknown>[])[0];

  it("reads the unchanged answer", async () => {
    answerWith(() => undefined);
    await expect(loadProfileVault()).resolves.toMatchObject({ items: [{ personalQuantity: 2 }] });
  });

  it("refuses a Vault card whose personal quantity is a string", async () => {
    answerWith((vault) => (firstItem(vault).personal_quantity = "2"));
    await expect(loadProfileVault()).rejects.toThrow();
  });

  // An empty Vault read from a broken answer is saved back as every copy set to 0.
  it.fails("refuses a Vault without its items list (fails until #937)", async () => {
    answerWith((vault) => delete vault.items);
    await expect(loadProfileVault()).rejects.toThrow();
  });

  it.fails("refuses a Vault whose items list is a string (fails until #937)", async () => {
    answerWith((vault) => (vault.items = "none"));
    await expect(loadProfileVault()).rejects.toThrow();
  });

  it.fails("refuses a Vault card without its season holds list (fails until #937)", async () => {
    answerWith((vault) => delete firstItem(vault).season_holds);
    await expect(loadProfileVault()).rejects.toThrow();
  });

  it.fails("refuses the answer to a save without its items list too (fails until #937)", async () => {
    answerWith((vault) => delete vault.items);
    await expect(saveProfileVault([], "vault-2-1")).rejects.toThrow();
  });
});
