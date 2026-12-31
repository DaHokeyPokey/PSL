import { afterEach, describe, expect, it, vi } from "vitest";

import {
  acceptSeasonInvite,
  acceptSeasonInviteById,
  adjustDraftPlayoffSeeds,
  archiveNotification,
  cancelSeason,
  cancelSeasonInvite,
  confirmMatchResult,
  declineSeasonInvite,
  declineSeasonInviteById,
  createSeason,
  deleteSeasonDraft,
  disputeMatchResult,
  editMatchResult,
  editPublishedMatch,
  finalizePlayoffBracket,
  finishCatchUp,
  generateDraftSchedule,
  generatePlayoffBracket,
  listNotifications,
  loadCatchUpStatus,
  loadCreateSeasonDefaults,
  listCommissionerUpcomingSeasons,
  loadMatchResult,
  loadMatchResultState,
  loadPlayoffBracket,
  loadPlayoffBracketById,
  loadRegularSeasonSnapshotForPlayoff,
  loadSeasonSchedule,
  loadSeason,
  listCommissionerDraftSeasons,
  loadAllCommissionerDraftSeasons,
  loadSeasonParticipants,
  loadSeasonStandings,
  loadWeeklySeasonStandings,
  markNotificationRead,
  archiveSeason,
  cancelMatch,
  forfeitMatch,
  publishPlayoffBracket,
  publishSeasonSchedule,
  publishSeason,
  removeSeasonParticipant,
  reopenPlayoffBracket,
  resetMatchResult,
  resolveMatchResult,
  sendSeasonInvite,
  searchSeasonInviteCandidates,
  setScheduleAgreedTime,
  setScheduleMainTable,
  shuffleDraftSchedule,
  submitMatchResult,
  updateSeasonDraft,
  updateSeasonSettings,
  validateDraftSchedule,
  withdrawMatchResult
} from "../../src/api/seasons";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function seasonEnvelope(overrides: Record<string, unknown> = {}): unknown {
  return {
    season: {
      id: "season-1",
      name: "Friday Sealed",
      status: "draft",
      selected_set: { id: "set-1", code: "fdn", name: "Foundations", group_code: "fdn", group_name: "Foundations" },
      selected_set_id: "set-1",
      secondary_selected_set: { id: "set-2", code: "dft", name: "Draft Booster Set" },
      secondary_selected_set_id: "set-2",
      additional_selected_sets: [
        { id: "set-2", code: "dft", name: "Draft Booster Set" },
        {
          id: "set-3",
          code: "mkm",
          name: "Murders at Karlov Manor",
          group_code: "mkm",
          group_name: "Murders at Karlov Manor"
        }
      ],
      additional_selected_set_ids: ["set-2", "set-3"],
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
      secondary_season_pack_count: 4,
      include_commissioner_as_member: true,
      max_copies_per_card: null,
      active_participant_count: 1,
      pending_invite_count: 0,
      current_user_role: "commissioner",
      user_is_participant: true,
      user_has_pending_invite: false,
      lifecycle_phase: "draft",
      can_publish: true,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null,
      settings_version: "2026-05-25T12:00:00.123456Z",
      ...overrides
    }
  };
}

function participantResponse(): unknown {
  return {
    items: [
      {
        id: "participant-1",
        user: {
          id: "user-2",
          username: "member",
          display_name: "Member",
          avatar_url: "/api/v1/seasons/season-1/members/user-2/avatar?v=0f1e2d3c4b5a6978"
        },
        role: "member",
        status: "active",
        joined_via: "invite_acceptance",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null,
        available_actions: ["remove"]
      }
    ],
    pending_invites: [
      {
        id: "invite-2",
        season_id: "season-1",
        invitee: { id: "user-3", username: "invited", display_name: "Invited" },
        invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
        status: "pending",
        expires_at: "2026-06-02T12:00:00Z",
        sent_at: "2026-05-25T12:00:00Z",
        resent_at: null,
        accepted_at: null,
        declined_at: null,
        canceled_at: null,
        available_actions: []
      }
    ],
    capabilities: {
      can_invite_users: true,
      can_remove_participants: true
    },
    pagination: { limit: 50, offset: 0, has_more: false }
  };
}

function scheduleEnvelope(status = "draft"): unknown {
  return {
    schedule: {
      id: "schedule-1",
      season_id: "season-1",
      status,
      version: 1,
      published_at: status === "published" ? "2026-06-01T12:00:00Z" : null,
      rounds: [
        {
          id: "round-1",
          round_number: 1,
          label: "Week 1",
          round_start_date: "2026-06-06"
        }
      ],
      matches: [
        {
          id: "match-1",
          round_number: 1,
          round_label: "Week 1",
          round_start_date: "2026-06-06",
          status: "scheduled",
          is_bye: false,
          is_main_table: false,
          player_one: {
            id: "user-1",
            username: "commish",
            display_name: "Commissioner",
            avatar_url: "/api/v1/seasons/season-1/members/user-1/avatar?v=0f1e2d3c4b5a6978"
          },
          player_two: { id: "user-2", username: "member", display_name: "Member", avatar_url: null },
          bye_player: null,
          agreed_match_time_at: null,
          agreed_match_time_set_by_user_id: null,
          result_summary: {
            status: "confirmed",
            winner_user_id: "user-1",
            player_one_game_wins: 2,
            player_two_game_wins: 1,
            display_text: "Commissioner wins 2-1"
          }
        }
      ],
      validation: {
        is_valid: true,
        blockers: [],
        expected_rounds: 1,
        expected_pairings: 1
      },
      warnings: status === "draft" ? ["existing_draft_replaced"] : [],
      participants: [
        {
          id: "user-1",
          username: "commish",
          display_name: "Commissioner",
          avatar_url: "/api/v1/seasons/season-1/members/user-1/avatar?v=0f1e2d3c4b5a6978"
        },
        { id: "user-2", username: "member", display_name: "Member", avatar_url: null }
      ]
    }
  };
}

function matchResultEnvelope(status = "pending"): unknown {
  return {
    result: {
      id: "result-1",
      match_id: "match-1",
      status,
      winner_user_id: status === "cancelled" ? null : "user-1",
      player_one_game_wins: status === "cancelled" ? null : 2,
      player_two_game_wins: status === "cancelled" ? null : 1,
      attempt_number: 1,
      auto_confirm_at: status === "pending" ? "2026-06-08T04:00:00Z" : null,
      submissions: [
        {
          id: "submission-1",
          user_id: "user-1",
          kind: "entry",
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          note: "Close games.",
          season_deck_id: "deck-1",
          season_deck_name: "Week One Tempo",
          has_deck: true,
          submitted_deck:
            status === "confirmed"
              ? {
                  season_deck_id: "deck-1",
                  season_deck_name: "Week One Tempo",
                  current_deck_name: "Tempo Two",
                  cards: [
                    {
                      card_printing_id: "card-1",
                      card_name: "Lightning Bolt",
                      set_code: "clu",
                      collector_number: "141",
                      card: {
                        id: "card-1",
                        name: "Lightning Bolt",
                        set: {
                          id: "set-clu",
                          code: "clu",
                          name: "Ravnica: Clue Edition",
                          released_at: "2024-02-23",
                          icon_svg_uri: null,
                          group_code: null,
                          group_name: null
                        },
                        collector_number: "141",
                        rarity: "uncommon",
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
                        image_uris: { small: "https://cards.scryfall.io/small/front/bolt.jpg" },
                        finishes: ["nonfoil", "foil"]
                      }
                    }
                  ]
                }
              : null,
          submitted_at: "2026-06-07T20:30:00Z",
          updated_at: "2026-06-07T20:30:00.123456Z"
        }
      ]
    }
  };
}

function disputedResultEnvelope(): unknown {
  const entered = matchResultEnvelope("disputed") as { result: { submissions: unknown[] } };
  return {
    result: {
      ...entered.result,
      submissions: [
        ...entered.result.submissions,
        {
          id: "submission-2",
          user_id: "user-2",
          kind: "dispute",
          winner_user_id: null,
          player_one_game_wins: null,
          player_two_game_wins: null,
          note: "He conceded game three.",
          season_deck_id: null,
          season_deck_name: null,
          has_deck: false,
          submitted_deck: null,
          submitted_at: "2026-06-08T01:00:00Z",
          updated_at: "2026-06-08T01:00:00Z"
        }
      ]
    }
  };
}

function standingsEnvelope(): unknown {
  return {
    standings: [
      {
        rank: 1,
        member: {
          id: "user-1",
          username: "commish",
          display_name: "Commissioner",
          avatar_url: "/api/v1/seasons/season-1/members/user-1/avatar?v=0f1e2d3c4b5a6978"
        },
        match_record: "1-0",
        game_wins: 2,
        total_points: 5,
        power_ranking: "-"
      }
    ]
  };
}

function playoffBracketEnvelope(status: "draft" | "finalized" | "published" = "published"): unknown {
  return {
    playoff_bracket: {
      id: "bracket-1",
      season_id: "season-1",
      status,
      size: 6,
      schedule: {
        id: "playoff-schedule-1",
        season_id: "season-1",
        kind: "playoff",
        status: status === "draft" ? "draft" : "published",
        version: 1,
        published_at: status === "draft" ? null : "2026-09-05T12:00:00Z"
      },
      generated_at: "2026-09-01T12:00:00Z",
      generated_by_user_id: "user-1",
      published_at: status === "draft" ? null : "2026-09-05T12:00:00Z",
      published_by_user_id: status === "draft" ? null : "user-1",
      finalized_at: status === "finalized" ? "2026-09-20T12:00:00Z" : null,
      finalized_by_user_id: status === "finalized" ? "user-1" : null,
      reopened_at: null,
      reopened_by_user_id: null,
      champion_user_id: status === "finalized" ? "user-1" : null,
      seeds: [
        {
          id: "seed-1",
          seed_number: 1,
          user_id: "user-1",
          season_participant_id: "participant-1",
          final_place: status === "finalized" ? 1 : null,
          final_label: status === "finalized" ? "Champion" : null
        },
        {
          id: "seed-2",
          seed_number: 2,
          user_id: "user-2",
          season_participant_id: "participant-2",
          final_place: status === "finalized" ? 2 : null,
          final_label: status === "finalized" ? "Runner-up" : null
        }
      ],
      matches: [
        {
          id: "playoff-match-1",
          round_number: 1,
          match_number: 1,
          label: "Quarterfinal 1",
          bracket_stage: "championship",
          match_id: "match-1",
          player_one_seed_number: 3,
          player_one_user_id: "user-3",
          player_two_seed_number: 6,
          player_two_user_id: "user-6",
          winner_user_id: "user-3",
          loser_user_id: "user-6",
          winner_place: null,
          loser_place: null,
          winner_to_match_id: "playoff-match-5",
          winner_to_slot: "player_one",
          loser_to_match_id: null,
          loser_to_slot: null,
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          round_start_date: "2026-09-05",
          round_end_date: "2026-09-11"
        },
        {
          id: "playoff-match-5",
          round_number: 3,
          match_number: 5,
          label: "Championship",
          bracket_stage: "championship",
          match_id: "match-5",
          player_one_seed_number: 1,
          player_one_user_id: "user-1",
          player_two_seed_number: 2,
          player_two_user_id: "user-2",
          winner_user_id: status === "finalized" ? "user-1" : null,
          loser_user_id: status === "finalized" ? "user-2" : null,
          winner_place: 1,
          loser_place: 2
        }
      ],
      warnings: ["six_player_first_round_byes"]
    }
  };
}

function regularSeasonSnapshotEnvelope(): unknown {
  return {
    regular_season_snapshot: {
      season: {
        id: "season-1",
        name: "Friday Sealed",
        status: "active",
        selected_set_id: "set-1",
        season_start_date: "2026-06-06",
        season_end_date: "2026-08-29",
        week_start_day: "saturday",
        business_timezone: "America/New_York",
        regular_season_finalized_at: "2026-09-05T12:00:00Z",
        playoffs_finalized_at: null
      },
      standings: [
        {
          rank: 1,
          user_id: "user-1",
          username: "commish",
          display_name: "Commissioner",
          match_record: "3-0",
          game_wins: 6,
          total_points: 15,
          power_ranking: "-"
        }
      ],
      leaderboard: [
        {
          seed_number: 1,
          user_id: "user-1",
          username: "commish",
          display_name: "Commissioner",
          match_record: "3-0",
          total_points: 15,
          power_ranking: "-"
        }
      ],
      matches: [
        {
          id: "match-1",
          round_number: 1,
          round_label: "Week 1",
          status: "completed",
          is_bye: false,
          player_one_user_id: "user-1",
          player_one_username: "commish",
          player_two_user_id: "user-2",
          player_two_username: "member",
          bye_user_id: null,
          bye_username: null,
          agreed_match_time_at: null,
          result_activity_started_at: "2026-06-07T20:00:00Z",
          result_status: "confirmed",
          winner_user_id: "user-1",
          winner_username: "commish",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          resolution_source: "player_agreement"
        }
      ],
      participants: [
        {
          user_id: "user-1",
          username: "commish",
          display_name: "Commissioner",
          role: "commissioner",
          status: "active",
          joined_at: "2026-05-25T12:00:00Z"
        },
        {
          user_id: "user-2",
          username: "member",
          display_name: null,
          role: "member",
          status: "active",
          joined_at: "2026-05-25T12:00:00Z"
        }
      ]
    },
    captured_at: "2026-09-05T12:05:00Z"
  };
}

function inviteEnvelope(status = "pending"): unknown {
  return {
    invite: {
      id: "invite-1",
      season_id: "season-1",
      invitee: { id: "user-2", username: "invitee", display_name: "Invitee" },
      invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
      status,
      expires_at: "2026-06-01T12:00:00Z",
      sent_at: "2026-05-25T12:00:00Z",
      resent_at: null,
      accepted_at: null,
      declined_at: null,
      canceled_at: null,
      available_actions: []
    }
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("season API", () => {
  it("loads Commissioner upcoming seasons and username-only invite candidates", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            (seasonEnvelope({
              active_participant_count: 1,
              lifecycle_phase: "scheduled",
              name: "Upcoming Season",
              status: "scheduled"
            }) as { season: unknown }).season
          ],
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
              user_id: "user-2",
              username: "embermage",
              invite_id: null,
              invite_status: "inviteable",
              can_invite: true
            },
            {
              user_id: "user-3",
              username: "declinedmage",
              invite_id: "invite-3",
              invite_status: "declined",
              can_invite: true
            }
          ],
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const upcoming = await listCommissionerUpcomingSeasons();
    const candidates = await searchSeasonInviteCandidates("season-1", { query: "ember" });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/commissioner/upcoming?limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/invites/search?q=ember&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(upcoming.items[0].name).toBe("Upcoming Season");
    expect(upcoming.items[0].status).toBe("scheduled");
    expect(candidates.items).toEqual([
      {
        userId: "user-2",
        username: "embermage",
        inviteId: null,
        inviteStatus: "inviteable",
        canInvite: true
      },
      {
        userId: "user-3",
        username: "declinedmage",
        inviteId: "invite-3",
        inviteStatus: "declined",
        canInvite: true
      }
    ]);
  });

  it("cancels a pending season invite through the scoped invite endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        invite: {
          id: "invite-1",
          season_id: "season-1",
          invitee: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
          invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
          status: "canceled",
          expires_at: "2026-07-01T12:00:00Z",
          sent_at: "2026-06-25T12:00:00Z",
          resent_at: null,
          accepted_at: null,
          declined_at: null,
          canceled_at: "2026-06-25T13:00:00Z",
          available_actions: []
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const invite = await cancelSeasonInvite("season-1", "invite-1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/invites/invite-1/cancel",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
    expect(invite.status).toBe("canceled");
    expect(invite.canceledAt).toBe("2026-06-25T13:00:00Z");
  });

  it("creates and lists Commissioner season drafts through scoped endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(
        jsonResponse(
          seasonEnvelope({
            secondary_selected_set: null,
            secondary_selected_set_id: null,
            additional_selected_sets: [],
            additional_selected_set_ids: [],
            secondary_season_pack_count: 0
          })
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          items: [(seasonEnvelope() as { season: unknown }).season],
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const created = await createSeason({
      name: " Friday Sealed ",
      selectedSetId: "set-1",
      secondarySelectedSetId: "set-2",
      additionalSelectedSetIds: ["set-2", "set-3"],
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      businessTimezone: "America/New_York",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      participantLimit: 8,
      deckMinimumSize: 40,
      initialPackCount: 6,
      seasonPackCount: 15,
      secondarySeasonPackCount: 4,
      includeCommissionerAsMember: false,
      maxCopiesPerCard: null
    });
    const updated = await updateSeasonDraft("season-1", {
      name: " Friday Sealed Reloaded ",
      selectedSetId: "set-1",
      secondarySelectedSetId: null,
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      businessTimezone: "America/New_York",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      participantLimit: 8,
      deckMinimumSize: 40,
      initialPackCount: 6,
      seasonPackCount: 15,
      secondarySeasonPackCount: 0,
      includeCommissionerAsMember: true,
      maxCopiesPerCard: null
    }, "2026-05-25T12:00:00.123456Z");
    const drafts = await listCommissionerDraftSeasons();

    expect(created.initialPackCount).toBe(6);
    expect(updated.seasonPackCount).toBe(15);
    expect(created.seasonPackCount).toBe(15);
    expect(created.secondarySelectedSetId).toBe("set-2");
    expect(created.additionalSelectedSetIds).toEqual(["set-2", "set-3"]);
    expect(created.additionalSelectedSets.map((set) => set.code)).toEqual(["dft", "mkm"]);
    // A set the card sync hasn't grouped yet has no group.
    expect(created.additionalSelectedSets.map((set) => set.groupCode)).toEqual([null, "mkm"]);
    expect(created.selectedSet).toMatchObject({ groupCode: "fdn", groupName: "Foundations" });
    expect(created.secondarySeasonPackCount).toBe(4);
    // The version a later settings save sends back (#909).
    expect(created.settingsVersion).toBe("2026-05-25T12:00:00.123456Z");
    expect(updated.secondarySelectedSetId).toBeNull();
    expect(updated.secondarySeasonPackCount).toBe(0);
    expect(drafts.items[0].name).toBe("Friday Sealed");
    expect(drafts.items[0].initialPackCount).toBe(6);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons",
      expect.objectContaining({
        body: JSON.stringify({
          name: "Friday Sealed",
          selected_set_id: "set-1",
          secondary_selected_set_id: "set-2",
          additional_selected_set_ids: ["set-2", "set-3"],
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
          secondary_season_pack_count: 4,
          include_commissioner_as_member: false,
          max_copies_per_card: null
        }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/settings",
      expect.objectContaining({
        body: JSON.stringify({
          name: "Friday Sealed Reloaded",
          selected_set_id: "set-1",
          secondary_selected_set_id: null,
          additional_selected_set_ids: [],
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
          max_copies_per_card: null,
          settings_version: "2026-05-25T12:00:00.123456Z"
        }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons/drafts?limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("loads every page of the Commissioner's season drafts, 100 at a time (#727)", async () => {
    const draft = (number: number) => (seasonEnvelope({ id: `season-${number}` }) as { season: unknown }).season;
    const page = (items: unknown[], offset: number, hasMore: boolean) =>
      jsonResponse({ items, pagination: { limit: 100, offset, has_more: hasMore } });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(page(Array.from({ length: 100 }, (_, index) => draft(index + 1)), 0, true))
      .mockResolvedValueOnce(page([draft(101)], 100, false));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const drafts = await loadAllCommissionerDraftSeasons();

    expect(drafts).toHaveLength(101);
    expect([drafts[0].id, drafts[100].id]).toEqual(["season-1", "season-101"]);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      "/api/v1/seasons/drafts?limit=100&offset=0",
      "/api/v1/seasons/drafts?limit=100&offset=100"
    ]);
  });

  it("fails the whole list of season drafts when a later page fails (#727)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [(seasonEnvelope() as { season: unknown }).season],
          pagination: { limit: 100, offset: 0, has_more: true }
        })
      )
      .mockResolvedValueOnce(jsonResponse({ detail: "Server error" }, { status: 500 })) as unknown as typeof fetch;

    await expect(loadAllCommissionerDraftSeasons()).rejects.toThrow();
  });

  it("loads backend-backed Create Season defaults", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        season_start_date: "2026-09-26",
        week_start_day: "saturday"
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const defaults = await loadCreateSeasonDefaults();

    expect(defaults).toEqual({
      seasonStartDate: "2026-09-26",
      weekStartDay: "saturday"
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/defaults/create",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("creates and deletes invite-only drafts without removed public workflow fields", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await createSeason({
      name: " Friday Sealed ",
      selectedSetId: "set-1",
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      businessTimezone: "America/New_York",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      participantLimit: 8,
      deckMinimumSize: 40,
      initialPackCount: 6,
      seasonPackCount: 15,
      includeCommissionerAsMember: false,
      maxCopiesPerCard: null
    });
    await deleteSeasonDraft("season-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons",
      expect.objectContaining({
        body: JSON.stringify({
          name: "Friday Sealed",
          selected_set_id: "set-1",
          secondary_selected_set_id: null,
          additional_selected_set_ids: [],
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
          include_commissioner_as_member: false,
          max_copies_per_card: null
        }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/draft",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("loads and mutates commissioner season resources through scoped endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(participantResponse()))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope()))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await loadSeason("season-1");
    const participants = await loadSeasonParticipants("season-1");
    await updateSeasonSettings("season-1", {
      selectedSetId: "set-1",
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      businessTimezone: "America/New_York",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      participantLimit: 8,
      deckMinimumSize: 40,
      initialPackCount: 6,
      seasonPackCount: 15,
      includeCommissionerAsMember: true,
      maxCopiesPerCard: null
    }, "2026-05-25T12:00:00.123456Z");
    await sendSeasonInvite("season-1", "user-2");
    await removeSeasonParticipant("season-1", "user-2");

    expect(participants.items[0].joinedVia).toBe("invite_acceptance");
    expect(participants.items[0].user.avatarUrl).toBe(
      "/api/v1/seasons/season-1/members/user-2/avatar?v=0f1e2d3c4b5a6978"
    );
    expect(participants.items[0].availableActions).toContain("remove");
    expect(participants.pendingInvites[0].invitee.displayName).toBe("Invited");
    expect(participants.capabilities.canInviteUsers).toBe(true);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/participants?limit=50&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons/season-1/settings",
      expect.objectContaining({
        body: JSON.stringify({
          selected_set_id: "set-1",
          secondary_selected_set_id: null,
          additional_selected_set_ids: [],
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
          max_copies_per_card: null,
          settings_version: "2026-05-25T12:00:00.123456Z"
        }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons/season-1/invites",
      expect.objectContaining({
        body: JSON.stringify({ invitee_user_id: "user-2" }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/seasons/season-1/participants/user-2",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("reads the set a season's included basic lands fall back to", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(seasonEnvelope({ included_basic_land_fallback_set: { code: "fdn", name: "Foundations" } }))
      )
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope({ included_basic_land_fallback_set: null }))) as unknown as typeof fetch;

    expect((await loadSeason("season-1")).includedBasicLandFallbackSet).toEqual({ code: "fdn", name: "Foundations" });
    expect((await loadSeason("season-1")).includedBasicLandFallbackSet).toBeNull();
  });

  it("publishes and archives season lifecycle through scoped endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await publishSeason("season-1");
    await archiveSeason("season-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/publish",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/archive",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("reads catch-up, finishes it, and lists what it is missing", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(seasonEnvelope({ catch_up: true, catch_up_finished_at: null, in_catch_up: true }))
      )
      .mockResolvedValueOnce(
        jsonResponse(
          seasonEnvelope({
            catch_up: true,
            catch_up_finished_at: "2026-12-02T15:00:00Z",
            in_catch_up: false
          })
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({
          missing_results: [
            { match_id: "match-2", round_number: 2, player_one_name: "Ana", player_two_name: "bo" }
          ],
          missing_weekly_adds: [{ user_id: "user-2", display_name: "bo", week_numbers: [1, 3] }]
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const season = await loadSeason("season-1");
    expect([season.catchUp, season.catchUpFinishedAt, season.inCatchUp]).toEqual([true, null, true]);
    const finished = await finishCatchUp("season-1");
    expect([finished.catchUp, finished.catchUpFinishedAt, finished.inCatchUp]).toEqual([
      true,
      "2026-12-02T15:00:00Z",
      false
    ]);
    expect(await loadCatchUpStatus("season-1")).toEqual({
      missingResults: [{ matchId: "match-2", roundNumber: 2, playerOneName: "Ana", playerTwoName: "bo" }],
      missingWeeklyAdds: [{ userId: "user-2", displayName: "bo", weekNumbers: [1, 3] }]
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/catch-up/finish",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(3, "/api/v1/seasons/season-1/catch-up", expect.anything());
  });

  // A list the server left out must not read as nothing missing: finishing catch-up can't be undone (#729).
  it.each([
    ["no lists", {}],
    ["no missing_results", { missing_weekly_adds: [] }],
    ["no missing_weekly_adds", { missing_results: [] }],
    ["missing_results that isn't a list", { missing_results: null, missing_weekly_adds: [] }],
    ["missing_weekly_adds that isn't a list", { missing_results: [], missing_weekly_adds: {} }],
    [
      "a player without week_numbers",
      { missing_results: [], missing_weekly_adds: [{ user_id: "user-2", display_name: "bo" }] }
    ],
    [
      "a week that isn't a number",
      { missing_results: [], missing_weekly_adds: [{ user_id: "user-2", display_name: "bo", week_numbers: [1, "3"] }] }
    ]
  ])("refuses a catch-up answer with %s (#729)", async (_name, answer) => {
    globalThis.fetch = vi.fn().mockResolvedValueOnce(jsonResponse(answer)) as unknown as typeof fetch;

    await expect(loadCatchUpStatus("season-1")).rejects.toThrow("Invalid catch-up response.");
  });

  it("reads two empty catch-up lists as nothing missing (#729)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ missing_results: [], missing_weekly_adds: [] })) as unknown as typeof fetch;

    expect(await loadCatchUpStatus("season-1")).toEqual({ missingResults: [], missingWeeklyAdds: [] });
  });

  it("cancels a season through the scoped lifecycle endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await cancelSeason("season-1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/cancel",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("loads and mutates season schedules through scoped schedule endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("draft")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("draft")))
      .mockResolvedValueOnce(
        jsonResponse({
          validation: {
            is_valid: true,
            blockers: [],
            expected_rounds: 1,
            expected_pairings: 1
          }
        })
      )
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(
        jsonResponse({
          match: {
            id: "match-1",
            round_number: 1,
            round_label: "Week 1",
            round_start_date: "2026-06-06",
            status: "scheduled",
            is_bye: false,
            is_main_table: false,
            player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
            player_two: { id: "user-2", username: "member", display_name: "Member" },
            bye_player: null,
            agreed_match_time_at: null,
            agreed_match_date: "2026-06-07",
            agreed_match_time_set_by_user_id: "user-1"
          }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          match: {
            id: "match-1",
            round_number: 1,
            round_label: "Week 1",
            round_start_date: "2026-06-06",
            status: "scheduled",
            is_bye: false,
            is_main_table: true,
            player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
            player_two: { id: "user-2", username: "member", display_name: "Member" },
            bye_player: null,
            agreed_match_time_at: "2026-06-07T20:00:00Z",
            agreed_match_time_set_by_user_id: "user-1"
          }
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          match: {
            id: "match-1",
            round_number: 2,
            round_label: "Week 2",
            round_start_date: "2026-06-13",
            status: "scheduled",
            is_bye: false,
            is_main_table: true,
            player_one: { id: "user-2", username: "member", display_name: "Member" },
            player_two: { id: "user-1", username: "commish", display_name: "Commissioner" },
            bye_player: null,
            agreed_match_time_at: null,
            agreed_match_time_set_by_user_id: null
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const published = await loadSeasonSchedule("season-1", "published");
    await generateDraftSchedule("season-1", true);
    await shuffleDraftSchedule("season-1", true);
    const validation = await validateDraftSchedule("season-1");
    await publishSeasonSchedule("season-1");
    // A date agreed without a time (D-155).
    const match = await setScheduleAgreedTime("season-1", "match-1", null, "2026-06-07");
    const mainTableMatch = await setScheduleMainTable("season-1", "match-1", true);
    const editedMatch = await editPublishedMatch("season-1", "match-1", {
      playerOneUserId: "user-2",
      playerTwoUserId: "user-1",
      roundNumber: 2
    });

    expect(published.matches[0]).toMatchObject({
      playerOne: {
        displayName: "Commissioner",
        avatarUrl: "/api/v1/seasons/season-1/members/user-1/avatar?v=0f1e2d3c4b5a6978"
      },
      playerTwo: { displayName: "Member", avatarUrl: null },
      roundLabel: "Week 1",
      isMainTable: false,
      status: "scheduled"
    });
    expect(published.participants).toEqual([
      {
        id: "user-1",
        username: "commish",
        displayName: "Commissioner",
        avatarUrl: "/api/v1/seasons/season-1/members/user-1/avatar?v=0f1e2d3c4b5a6978"
      },
      { id: "user-2", username: "member", displayName: "Member", avatarUrl: null }
    ]);
    expect(validation.isValid).toBe(true);
    expect(match.agreedMatchTimeAt).toBeNull();
    expect(match.agreedMatchDate).toBe("2026-06-07");
    expect(mainTableMatch.isMainTable).toBe(true);
    expect(editedMatch).toMatchObject({
      playerOne: { username: "member" },
      playerTwo: { username: "commish" },
      roundLabel: "Week 2",
      roundNumber: 2
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/schedule?view=published",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/schedule/draft/generate",
      expect.objectContaining({
        body: JSON.stringify({ replace_existing: true }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons/season-1/schedule/draft/shuffle",
      expect.objectContaining({
        body: JSON.stringify({ replace_existing: true }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons/season-1/schedule/draft/validation",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/seasons/season-1/schedule/publish",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
      expect.objectContaining({
        body: JSON.stringify({ agreed_match_date: "2026-06-07", agreed_match_time_at: null }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/api/v1/seasons/season-1/schedule/matches/match-1/main-table",
      expect.objectContaining({
        body: JSON.stringify({ is_main_table: true }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      "/api/v1/seasons/season-1/schedule/matches/match-1",
      expect.objectContaining({
        body: JSON.stringify({
          player_one_user_id: "user-2",
          player_two_user_id: "user-1",
          round_number: 2
        }),
        method: "PUT"
      })
    );
  });

  it("loads selected weekly standings snapshot", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(standingsEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const standings = await loadWeeklySeasonStandings("season-1", 2);

    expect(standings[0]).toMatchObject({
      gameWins: 2,
      matchRecord: "1-0",
      member: { avatarUrl: "/api/v1/seasons/season-1/members/user-1/avatar?v=0f1e2d3c4b5a6978" },
      totalPoints: 5
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/standings?week=2",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("keeps a deleted deck's stored name and snapshot cards with no deck id (#511)", async () => {
    const envelope = matchResultEnvelope("confirmed") as {
      result: { submissions: Array<Record<string, unknown> & { submitted_deck: Record<string, unknown> }> };
    };
    const [submission] = envelope.result.submissions;
    submission.season_deck_id = null;
    submission.submitted_deck = { ...submission.submitted_deck, season_deck_id: null, current_deck_name: null };
    globalThis.fetch = vi.fn().mockResolvedValueOnce(jsonResponse(envelope)) as unknown as typeof fetch;

    const loaded = await loadMatchResult("season-1", "match-1");

    expect(loaded?.submissions[0]).toMatchObject({ seasonDeckId: null, hasDeck: true });
    expect(loaded?.submissions[0].submittedDeck).toMatchObject({
      seasonDeckId: null,
      seasonDeckName: "Week One Tempo",
      currentDeckName: null
    });
    expect(loaded?.submissions[0].submittedDeck?.cards.map((card) => card.cardName)).toEqual(["Lightning Bolt"]);
  });

  it("reads a match with no result yet as null, not as an error (#740)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ result: null, locked_reason: null }))
      .mockResolvedValueOnce(
        jsonResponse({
          result: null,
          locked_reason: "Results can't change once the season is archived.",
          // The players' time zones, as the server lets this viewer see them (#795); an empty seat has none.
          player_one: { id: "user-1", time_zone: "America/Chicago" },
          player_two: null
        })
      ) as unknown as typeof fetch;

    expect(await loadMatchResult("season-1", "match-1")).toBeNull();
    expect(await loadMatchResultState("season-1", "match-1")).toEqual({
      lockedReason: "Results can't change once the season is archived.",
      result: null,
      timeZones: { "user-1": "America/Chicago" }
    });
  });

  it("reads who settled a result and when (#733)", async () => {
    const envelope = matchResultEnvelope("confirmed") as { result: Record<string, unknown> };
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        result: {
          ...envelope.result,
          resolved_by_user_id: "user-9",
          resolved_at: "2026-06-09T22:15:00Z",
          resolution_source: "submission_chosen"
        },
        locked_reason: null
      })
    ) as unknown as typeof fetch;

    expect(await loadMatchResultState("season-1", "match-1")).toMatchObject({
      lockedReason: null,
      result: { resolutionSource: "submission_chosen", resolvedAt: "2026-06-09T22:15:00Z", resolvedByUserId: "user-9" }
    });
  });

  it("loads and mutates result and standings endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending")))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending"), { status: 201 }))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("confirmed")))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending")))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("forfeit")))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("cancelled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const loadedResult = await loadMatchResult("season-1", "match-1");
    const submitted = await submitMatchResult("season-1", "match-1", {
      winnerUserId: "user-1",
      playerOneGameWins: 2,
      playerTwoGameWins: 1,
      note: "Close games.",
      seasonDeckId: "deck-1"
    });
    const resolved = await resolveMatchResult("season-1", "match-1", { submissionId: "submission-1" });
    await resetMatchResult("season-1", "match-1");
    await forfeitMatch("season-1", "match-1", { winnerUserId: "user-1" });
    const cancelled = await cancelMatch("season-1", "match-1");
    const standings = await loadSeasonStandings("season-1");

    expect(loadedResult?.submissions[0]).toMatchObject({
      note: "Close games.",
      seasonDeckId: "deck-1",
      hasDeck: true,
      submittedDeck: null,
      userId: "user-1"
    });
    expect(submitted.status).toBe("pending");
    expect(resolved.submissions[0].submittedDeck).toMatchObject({
      seasonDeckName: "Week One Tempo",
      currentDeckName: "Tempo Two"
    });
    expect(resolved.submissions[0].submittedDeck?.cards[0]).toMatchObject({
      cardName: "Lightning Bolt",
      setCode: "clu",
      // The printing's summary rides along, so the deck pop-up needs no card search (#468).
      card: {
        id: "card-1",
        cmc: "1",
        colorIdentity: ["R"],
        colors: ["R"],
        finishes: ["nonfoil", "foil"],
        manaCost: "{R}",
        set: { code: "clu", name: "Ravnica: Clue Edition" },
        typeLine: "Instant"
      }
    });
    expect(cancelled.status).toBe("cancelled");
    expect(standings[0]).toMatchObject({
      gameWins: 2,
      matchRecord: "1-0",
      powerRanking: "-",
      totalPoints: 5
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/matches/match-1/result",
      expect.objectContaining({ credentials: "include" })
    );
    expect(loadedResult).toMatchObject({ autoConfirmAt: "2026-06-08T04:00:00Z" });
    expect(loadedResult?.submissions[0]).toMatchObject({
      kind: "entry",
      updatedAt: "2026-06-07T20:30:00.123456Z"
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/matches/match-1/result",
      expect.objectContaining({
        body: JSON.stringify({
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          note: "Close games.",
          season_deck_id: "deck-1"
        }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons/season-1/matches/match-1/result/resolve",
      expect.objectContaining({
        body: JSON.stringify({ submission_id: "submission-1" }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/api/v1/seasons/season-1/standings",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("edits, withdraws, confirms or disputes the version of the entry the player saw", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending")))
      .mockResolvedValueOnce(jsonResponse({ result: { ...(matchResultEnvelope("pending") as { result: object }).result, submissions: [], auto_confirm_at: null } }))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("confirmed")))
      .mockResolvedValueOnce(jsonResponse(disputedResultEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await editMatchResult("season-1", "match-1", {
      entryVersion: "2026-06-07T20:30:00.123456Z",
      winnerUserId: "user-1",
      playerOneGameWins: 2,
      playerTwoGameWins: 0,
      note: "Fixed the score.",
      seasonDeckId: null
    });
    const withdrawn = await withdrawMatchResult("season-1", "match-1", "2026-06-07T20:30:00.123456+00:00");
    await confirmMatchResult("season-1", "match-1", {
      entryVersion: "2026-06-07T20:30:00.123456Z",
      seasonDeckId: "deck-2"
    });
    const disputed = await disputeMatchResult("season-1", "match-1", {
      entryVersion: "2026-06-07T20:30:00.123456Z",
      seasonDeckId: null,
      note: "He conceded game three."
    });

    expect(withdrawn).toMatchObject({ autoConfirmAt: null, submissions: [] });
    // A dispute row carries the disputing player's note and no score.
    expect(disputed.submissions[1]).toMatchObject({
      hasDeck: false,
      kind: "dispute",
      note: "He conceded game three.",
      playerOneGameWins: null,
      playerTwoGameWins: null,
      winnerUserId: null
    });
    const path = "/api/v1/seasons/season-1/matches/match-1/result";
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      path,
      expect.objectContaining({
        body: JSON.stringify({
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 0,
          note: "Fixed the score.",
          season_deck_id: null,
          entry_version: "2026-06-07T20:30:00.123456Z"
        }),
        method: "PATCH"
      })
    );
    // Encoded, so the server doesn't read the "+" as a space.
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `${path}?entry_version=2026-06-07T20%3A30%3A00.123456%2B00%3A00`,
      expect.objectContaining({ method: "DELETE" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `${path}/confirm`,
      expect.objectContaining({
        body: JSON.stringify({
          entry_version: "2026-06-07T20:30:00.123456Z",
          season_deck_id: "deck-2"
        }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      `${path}/dispute`,
      expect.objectContaining({
        body: JSON.stringify({
          entry_version: "2026-06-07T20:30:00.123456Z",
          season_deck_id: null,
          note: "He conceded game three."
        }),
        method: "POST"
      })
    );
  });

  it("loads and mutates playoff brackets through scoped playoff endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("draft"), { status: 201 }))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("draft")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("finalized")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const loaded = await loadPlayoffBracket("season-1");
    await generatePlayoffBracket("season-1");
    await adjustDraftPlayoffSeeds("season-1", ["user-2", "user-1"]);
    await publishPlayoffBracket("season-1");
    const finalized = await finalizePlayoffBracket("season-1");
    await reopenPlayoffBracket("season-1");

    expect(loaded.size).toBe(6);
    expect(loaded.schedule.kind).toBe("playoff");
    // Where each match's winner and loser go, for the match page's "Winner of A vs B" (#739).
    expect(loaded.matches[0]).toMatchObject({
      loserToMatchId: null,
      loserToSlot: null,
      winnerToMatchId: "playoff-match-5",
      winnerToSlot: "player_one"
    });
    expect(loaded.matches[1]).toMatchObject({
      label: "Championship",
      playerOneSeedNumber: 1,
      playerTwoSeedNumber: 2
    });
    expect(finalized.championUserId).toBe("user-1");
    expect(finalized.seeds[0]).toMatchObject({
      finalLabel: "Champion",
      finalPlace: 1,
      seedNumber: 1
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/playoffs",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/playoffs/generate",
      expect.objectContaining({
        body: JSON.stringify({}),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons/season-1/playoffs/draft/seeds",
      expect.objectContaining({
        body: JSON.stringify({ seed_user_ids: ["user-2", "user-1"] }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons/season-1/playoffs/publish",
      // By default the server checks the seed order (#594).
      expect.objectContaining({ body: JSON.stringify({ keep_seed_order: false }), method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/seasons/season-1/playoffs/finalize",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/season-1/playoffs/reopen",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("loads a dedicated playoff route and its frozen regular-season snapshot", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("draft")))
      .mockResolvedValueOnce(jsonResponse(regularSeasonSnapshotEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const bracket = await loadPlayoffBracketById("season-1", "bracket-1");
    const snapshot = await loadRegularSeasonSnapshotForPlayoff("season-1", "bracket-1");

    expect(bracket.status).toBe("draft");
    expect(snapshot.capturedAt).toBe("2026-09-05T12:05:00Z");
    expect(snapshot.season.name).toBe("Friday Sealed");
    expect(snapshot.leaderboard[0]).toMatchObject({ seedNumber: 1, username: "commish" });
    expect(snapshot.matches[0]).toMatchObject({
      playerOneUsername: "commish",
      resultStatus: "confirmed",
      roundLabel: "Week 1"
    });
    // Its first match's games won and the days of its round (#746); null where the server knows none.
    expect(bracket.matches[0]).toMatchObject({
      playerOneGameWins: 2,
      playerTwoGameWins: 1,
      roundEndDate: "2026-09-11",
      roundStartDate: "2026-09-05"
    });
    expect(bracket.matches[1]).toMatchObject({
      playerOneGameWins: null,
      playerTwoGameWins: null,
      roundEndDate: null,
      roundStartDate: null
    });
    // The snapshot's stored players, so its match lines can show display names (#496).
    expect(snapshot.participants).toEqual([
      { id: "user-1", username: "commish", displayName: "Commissioner" },
      { id: "user-2", username: "member", displayName: null }
    ]);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/playoffs/bracket-1",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/playoffs/bracket-1/regular-season",
      expect.objectContaining({ credentials: "include" })
    );
  });

  it("sends invite tokens only in authenticated request bodies", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("accepted")))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("declined")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await acceptSeasonInvite("raw-token");
    await declineSeasonInvite("raw-token");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/invites/accept",
      expect.objectContaining({
        body: JSON.stringify({ token: "raw-token" }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/invites/decline",
      expect.objectContaining({
        body: JSON.stringify({ token: "raw-token" }),
        method: "POST"
      })
    );
  });

  it("accepts and declines current-user invite notifications without token bodies", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("accepted")))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope("declined")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await acceptSeasonInviteById("invite-1");
    await declineSeasonInviteById("invite-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/invites/invite-1/accept",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/invites/invite-1/decline",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("raw-token");
  });

  it("loads and updates current-user notifications without exposing metadata fields", async () => {
    const notification = {
      id: "notification-1",
      season_id: "season-1",
      actor_user_id: "user-1",
      type: "season_invite",
      status: "unread",
      title: "Season invite: Friday Sealed",
      body: "You were invited to Friday Sealed.",
      resource_type: "season_invite",
      resource_id: "invite-1",
      metadata: { season_name: "Friday Sealed" },
      read_at: null,
      archived_at: null,
      created_at: "2026-05-25T12:00:00Z"
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [notification],
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      )
      .mockResolvedValueOnce(jsonResponse({ notification: { ...notification, status: "read" } }))
      .mockResolvedValueOnce(
        jsonResponse({ notification: { ...notification, status: "archived" } })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await listNotifications({ status: "unread" });
    await markNotificationRead("notification-1");
    await archiveNotification("notification-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/notifications?status=unread&limit=25&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/notifications/notification-1/read",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons/notifications/notification-1/archive",
      expect.objectContaining({ method: "POST" })
    );
    expect(result.items[0].title).toBe("Season invite: Friday Sealed");
    expect(result.items[0].metadata).toEqual({ seasonName: "Friday Sealed" });
  });

  it("reads each notification's season name and sender name", async () => {
    // The list names the season and the sender (#272); a notice no one sent has no sender.
    const notification = {
      id: "notification-1",
      season_id: "season-1",
      actor_user_id: null,
      type: "match_time_updated",
      status: "unread",
      title: "Agreed match time updated",
      body: "Your Week 1 match vs Bea is now set for Wed, Dec 2, 9:00 PM EST.",
      resource_type: "season_match",
      resource_id: "match-1",
      invite_actionable: null,
      season_name: "Friday Sealed",
      actor_name: null,
      metadata: {},
      read_at: null,
      archived_at: null,
      created_at: "2026-05-25T12:00:00Z"
    };
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        items: [notification, { ...notification, id: "notification-2", actor_name: "Commander" }],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    ) as unknown as typeof fetch;

    const result = await listNotifications({ status: "unread" });

    expect(result.items.map(({ seasonName, actorName }) => ({ seasonName, actorName }))).toEqual([
      { seasonName: "Friday Sealed", actorName: null },
      { seasonName: "Friday Sealed", actorName: "Commander" }
    ]);
  });

  it("reads each match notification's week or playoff round and whether the viewer plays in it", async () => {
    // The Profile's rows name the match: "Data confirmed your Week 1 result" (#707, D-272).
    const notification = {
      id: "notification-1",
      season_id: "season-1",
      actor_user_id: "user-2",
      type: "match_result",
      status: "unread",
      title: "Match result confirmed",
      body: "Data confirmed your Week 1 match result vs Bea.",
      resource_type: "season_match",
      resource_id: "match-1",
      invite_actionable: null,
      season_name: "Friday Sealed",
      actor_name: "Data",
      match_label: "Week 1",
      viewer_in_match: true,
      metadata: {},
      read_at: null,
      archived_at: null,
      created_at: "2026-05-25T12:00:00Z"
    };
    const older: Record<string, unknown> = { ...notification };
    delete older.match_label;
    delete older.viewer_in_match;
    globalThis.fetch = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        items: [
          notification,
          { ...notification, id: "notification-2", match_label: "Semifinal", viewer_in_match: false },
          { ...notification, id: "notification-3", match_label: null, viewer_in_match: null },
          // A server from before the field.
          { ...older, id: "notification-4" }
        ],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    ) as unknown as typeof fetch;

    const result = await listNotifications({ status: "unread" });

    expect(result.items.map(({ matchLabel, viewerInMatch }) => ({ matchLabel, viewerInMatch }))).toEqual([
      { matchLabel: "Week 1", viewerInMatch: true },
      { matchLabel: "Semifinal", viewerInMatch: false },
      { matchLabel: null, viewerInMatch: false },
      { matchLabel: null, viewerInMatch: false }
    ]);
  });
});
