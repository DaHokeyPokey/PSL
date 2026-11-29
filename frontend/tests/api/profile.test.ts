import { afterEach, describe, expect, it, vi } from "vitest";

import {
  loadProfile,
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
  selectedTitle = null,
  username = "planeswalker"
}: {
  avatarUrl?: string | null;
  selectedTitle?: { id: string; name: string } | null;
  username?: string;
} = {}): unknown {
  return {
    profile: {
      id: "user-1",
      username,
      display_name: "Planeswalker",
      avatar_url: avatarUrl,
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
          display_name: "Ember Mage"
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

function profileVaultEnvelope(personalQuantity = 2, seasonFloorQuantity = 1): unknown {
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
              icon_svg_uri: "https://svgs.scryfall.io/sets/fdn.svg"
            },
            collector_number: "16",
            rarity: "common",
            mana_cost: "{1}{W}",
            cmc: "2",
            type_line: "Creature - Cat",
            oracle_text: "When Helpful Hunter enters, gain 1 life.",
            image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" }
          },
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
      personalQuantity: 2,
      seasonFloorQuantity: 1,
      seasonHolds: [{ quantity: 1, seasonId: "season-1", seasonName: "Season Alpha" }],
      totalQuantity: 3,
      card: {
        collectorNumber: "16",
        name: "Helpful Hunter",
        set: { code: "fdn", iconSvgUri: "https://svgs.scryfall.io/sets/fdn.svg", name: "Foundations" }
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
