import { afterEach, describe, expect, it, vi } from "vitest";

import {
  acceptSeasonInvite,
  adjustDraftPlayoffSeeds,
  approveSeasonJoinRequest,
  archiveNotification,
  declineSeasonInvite,
  createSeason,
  denySeasonJoinRequest,
  finalizePlayoffBracket,
  generateDraftSchedule,
  generatePlayoffBracket,
  listNotifications,
  loadCommissionerSeasonFocus,
  loadMatchResult,
  loadPlayoffBracket,
  loadSeasonSchedule,
  loadSeason,
  listCommissionerDraftSeasons,
  loadSeasonParticipants,
  loadSeasonStandings,
  markNotificationRead,
  archiveSeason,
  cancelMatch,
  forfeitMatch,
  publishPlayoffBracket,
  publishSeasonSchedule,
  publishSeason,
  removeSeasonParticipant,
  replaceDraftSchedule,
  reopenPlayoffBracket,
  resetMatchResult,
  resolveMatchResult,
  requestSeasonParticipation,
  searchSeasons,
  sendSeasonInvite,
  setScheduleAgreedTime,
  shuffleDraftSchedule,
  submitMatchResult,
  updateSeasonDraft,
  updateSeasonSettings,
  validateDraftSchedule
} from "../../src/api/seasons";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function seasonEnvelope(): unknown {
  return {
    season: {
      id: "season-1",
      name: "Friday Sealed",
      description: "Weekly sealed season",
      status: "draft",
      visibility: "private",
      selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
      selected_set_id: "set-1",
      season_start_date: "2026-06-06",
      week_start_day: "saturday",
      business_timezone: "America/New_York",
      join_policy: "request_to_join",
      season_end_date: "2026-08-29",
      playoff_start_date: "2026-09-05",
      playoff_end_date: "2026-09-12",
      playoff_slots: 4,
      participant_limit: 8,
      deck_minimum_size: 40,
      initial_pack_count: 6,
      season_pack_count: 15,
      max_copies_per_card: null,
      active_participant_count: 1,
      pending_invite_count: 0,
      pending_join_request_count: 1,
      current_user_role: "commissioner",
      user_is_participant: true,
      user_has_pending_invite: false,
      user_has_pending_join_request: false,
      lifecycle_phase: "draft",
      can_publish: true,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null
    }
  };
}

function participantResponse(): unknown {
  return {
    items: [
      {
        id: "participant-1",
        user: { id: "user-2", username: "member", display_name: "Member" },
        role: "member",
        status: "active",
        joined_via: "join_request_approval",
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
    pending_join_requests: [
      {
        id: "join-request-1",
        season_id: "season-1",
        requester: { id: "user-4", username: "requester", display_name: "Requester" },
        status: "pending",
        request_note: "I would like to join.",
        decided_by_user_id: null,
        decided_at: null,
        decision_note: null,
        available_actions: ["approve", "deny"]
      }
    ],
    capabilities: {
      can_invite_users: true,
      can_request_join: false,
      can_approve_join_requests: true,
      can_deny_join_requests: true,
      can_remove_participants: true,
      join_request_cutoff_date: "2026-06-12",
      join_request_cutoff_passed: false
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
          player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
          player_two: { id: "user-2", username: "member", display_name: "Member" },
          bye_player: null,
          agreed_match_time_at: null,
          agreed_match_time_set_by_user_id: null
        }
      ],
      validation: {
        is_valid: true,
        blockers: [],
        expected_rounds: 1,
        expected_pairings: 1
      },
      warnings: status === "draft" ? ["existing_draft_replaced"] : []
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
      submissions: [
        {
          id: "submission-1",
          user_id: "user-1",
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          note: "Close games.",
          submitted_at: "2026-06-07T20:30:00Z"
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
        member: { id: "user-1", username: "commish", display_name: "Commissioner" },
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
          loser_place: null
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

function joinRequestEnvelope(status = "pending"): unknown {
  return {
    join_request: {
      id: "join-request-1",
      season_id: "season-1",
      requester: { id: "user-2", username: "requester", display_name: "Requester" },
      status,
      request_note: "I would like to join.",
      decided_by_user_id: null,
      decided_at: null,
      decision_note: null,
      available_actions: status === "pending" ? ["approve", "deny"] : []
    }
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("season API", () => {
  it("searches seasons and requests participation through season endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          items: [
            {
              id: "season-1",
              name: "Friday Sealed",
              selected_set: { code: "fdn", name: "Foundations" },
              season_start_date: "2026-06-06",
              status: "draft",
              active_participant_count: 3,
              participant_limit: 8,
              commissioner: { username: "commish", display_name: "Commissioner" },
              user_is_participant: false,
              user_has_pending_invite: false,
              user_has_pending_join_request: false,
              available_actions: ["request_join"]
            }
          ],
          pagination: { limit: 10, offset: 0, has_more: false }
        })
      )
      .mockResolvedValueOnce(jsonResponse(joinRequestEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await searchSeasons({ limit: 10, offset: 0, query: "Friday Sealed" });
    const joinRequest = await requestSeasonParticipation("season-1", "I would like to join.");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/search?q=Friday+Sealed&limit=10&offset=0",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/join-requests",
      expect.objectContaining({
        body: JSON.stringify({ request_note: "I would like to join." }),
        method: "POST"
      })
    );
    expect(result.items[0]).toMatchObject({
      availableActions: ["request_join"],
      name: "Friday Sealed",
      participantLimit: 8,
      userHasPendingJoinRequest: false
    });
    expect(joinRequest.status).toBe("pending");
  });

  it("loads the Commissioner season focus through the scoped endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({
        focus: "upcoming",
        season: (seasonEnvelope() as { season: unknown }).season
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await loadCommissionerSeasonFocus();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/commissioner-focus",
      expect.objectContaining({ credentials: "include" })
    );
    expect(result.focus).toBe("upcoming");
    expect(result.season?.name).toBe("Friday Sealed");
    expect(result.season?.currentUserRole).toBe("commissioner");
  });

  it("creates and lists Commissioner season drafts through scoped endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope(), { status: 201 }))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()))
      .mockResolvedValueOnce(
        jsonResponse({
          items: [(seasonEnvelope() as { season: unknown }).season],
          pagination: { limit: 25, offset: 0, has_more: false }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const created = await createSeason({
      name: " Friday Sealed ",
      description: " Weekly sealed season ",
      selectedSetId: "set-1",
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      businessTimezone: "America/New_York",
      joinPolicy: "request_to_join",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      participantLimit: 8,
      deckMinimumSize: 40,
      initialPackCount: 6,
      seasonPackCount: 15,
      maxCopiesPerCard: null,
      visibility: "private"
    });
    const updated = await updateSeasonDraft("season-1", {
      name: " Friday Sealed Reloaded ",
      description: null,
      selectedSetId: "set-1",
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      businessTimezone: "America/New_York",
      joinPolicy: "request_to_join",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      participantLimit: 8,
      deckMinimumSize: 40,
      initialPackCount: 6,
      seasonPackCount: 15,
      maxCopiesPerCard: null,
      visibility: "private"
    });
    const drafts = await listCommissionerDraftSeasons();

    expect(created.initialPackCount).toBe(6);
    expect(updated.seasonPackCount).toBe(15);
    expect(created.seasonPackCount).toBe(15);
    expect(drafts.items[0].name).toBe("Friday Sealed");
    expect(drafts.items[0].initialPackCount).toBe(6);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons",
      expect.objectContaining({
        body: JSON.stringify({
          name: "Friday Sealed",
          description: "Weekly sealed season",
          selected_set_id: "set-1",
          season_start_date: "2026-06-06",
          week_start_day: "saturday",
          business_timezone: "America/New_York",
          join_policy: "request_to_join",
          season_end_date: "2026-08-29",
          playoff_start_date: "2026-09-05",
          playoff_end_date: "2026-09-12",
          playoff_slots: 4,
          participant_limit: 8,
          deck_minimum_size: 40,
          initial_pack_count: 6,
          season_pack_count: 15,
          max_copies_per_card: null,
          visibility: "private"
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
          description: null,
          selected_set_id: "set-1",
          season_start_date: "2026-06-06",
          week_start_day: "saturday",
          business_timezone: "America/New_York",
          join_policy: "request_to_join",
          season_end_date: "2026-08-29",
          playoff_start_date: "2026-09-05",
          playoff_end_date: "2026-09-12",
          playoff_slots: 4,
          participant_limit: 8,
          deck_minimum_size: 40,
          initial_pack_count: 6,
          season_pack_count: 15,
          max_copies_per_card: null,
          visibility: "private"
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

  it("loads and mutates commissioner season resources through scoped endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(participantResponse()))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(inviteEnvelope()))
      .mockResolvedValueOnce(jsonResponse(joinRequestEnvelope("approved")))
      .mockResolvedValueOnce(jsonResponse(joinRequestEnvelope("declined")))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await loadSeason("season-1");
    const participants = await loadSeasonParticipants("season-1");
    await updateSeasonSettings("season-1", {
      selectedSetId: "set-1",
      seasonStartDate: "2026-06-06",
      weekStartDay: "saturday",
      businessTimezone: "America/New_York",
      joinPolicy: "request_to_join",
      seasonEndDate: "2026-08-29",
      playoffStartDate: "2026-09-05",
      playoffEndDate: "2026-09-12",
      playoffSlots: 4,
      participantLimit: 8,
      deckMinimumSize: 40,
      initialPackCount: 6,
      seasonPackCount: 15,
      maxCopiesPerCard: null,
      visibility: "private"
    });
    await sendSeasonInvite("season-1", "user-2");
    await approveSeasonJoinRequest("season-1", "join-request-1", "Approved.");
    await denySeasonJoinRequest("season-1", "join-request-1", "Declined.");
    await removeSeasonParticipant("season-1", "user-2");

    expect(participants.items[0].joinedVia).toBe("join_request_approval");
    expect(participants.items[0].availableActions).toContain("remove");
    expect(participants.pendingInvites[0].invitee.displayName).toBe("Invited");
    expect(participants.pendingJoinRequests[0].availableActions).toEqual(["approve", "deny"]);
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
          season_start_date: "2026-06-06",
          week_start_day: "saturday",
          business_timezone: "America/New_York",
          join_policy: "request_to_join",
          season_end_date: "2026-08-29",
          playoff_start_date: "2026-09-05",
          playoff_end_date: "2026-09-12",
          playoff_slots: 4,
          participant_limit: 8,
          deck_minimum_size: 40,
          initial_pack_count: 6,
          season_pack_count: 15,
          max_copies_per_card: null,
          visibility: "private"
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
      "/api/v1/seasons/season-1/join-requests/join-request-1/approve",
      expect.objectContaining({
        body: JSON.stringify({ decision_note: "Approved." }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/season-1/join-requests/join-request-1/decline",
      expect.objectContaining({
        body: JSON.stringify({ decision_note: "Declined." }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/api/v1/seasons/season-1/participants/user-2",
      expect.objectContaining({ method: "DELETE" })
    );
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

  it("loads and mutates season schedules through scoped schedule endpoints", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope("draft")))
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
            player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
            player_two: { id: "user-2", username: "member", display_name: "Member" },
            bye_player: null,
            agreed_match_time_at: "2026-06-07T20:00:00Z",
            agreed_match_time_set_by_user_id: "user-1"
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const published = await loadSeasonSchedule("season-1", "published");
    await replaceDraftSchedule("season-1", {
      byes: [],
      matches: [
        {
          playerOneUserId: "user-1",
          playerTwoUserId: "user-2",
          roundNumber: 1
        }
      ],
      replaceExisting: true
    });
    await generateDraftSchedule("season-1", true);
    await shuffleDraftSchedule("season-1", true);
    const validation = await validateDraftSchedule("season-1");
    await publishSeasonSchedule("season-1");
    const match = await setScheduleAgreedTime(
      "season-1",
      "match-1",
      "2026-06-07T20:00:00Z"
    );

    expect(published.matches[0]).toMatchObject({
      playerOne: { displayName: "Commissioner" },
      roundLabel: "Week 1",
      status: "scheduled"
    });
    expect(validation.isValid).toBe(true);
    expect(match.agreedMatchTimeAt).toBe("2026-06-07T20:00:00Z");
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/seasons/season-1/schedule?view=published",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/schedule/draft",
      expect.objectContaining({
        body: JSON.stringify({
          byes: [],
          matches: [
            {
              player_one_user_id: "user-1",
              player_two_user_id: "user-2",
              round_number: 1
            }
          ],
          replace_existing: true
        }),
        method: "PUT"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/seasons/season-1/schedule/draft/generate",
      expect.objectContaining({
        body: JSON.stringify({ replace_existing: true }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons/season-1/schedule/draft/shuffle",
      expect.objectContaining({
        body: JSON.stringify({ replace_existing: true }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/seasons/season-1/schedule/draft/validation",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/season-1/schedule/publish",
      expect.objectContaining({ method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
      expect.objectContaining({
        body: JSON.stringify({ agreed_match_time_at: "2026-06-07T20:00:00Z" }),
        method: "PUT"
      })
    );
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
      note: "Close games."
    });
    await resolveMatchResult("season-1", "match-1", { submissionId: "submission-1" });
    await resetMatchResult("season-1", "match-1");
    await forfeitMatch("season-1", "match-1", { winnerUserId: "user-1" });
    const cancelled = await cancelMatch("season-1", "match-1");
    const standings = await loadSeasonStandings("season-1");

    expect(loadedResult.submissions[0]).toMatchObject({
      note: "Close games.",
      userId: "user-1"
    });
    expect(submitted.status).toBe("pending");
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
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/seasons/season-1/matches/match-1/result-submissions",
      expect.objectContaining({
        body: JSON.stringify({
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          note: "Close games."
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
      expect.objectContaining({ method: "POST" })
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

  it("loads and updates current-user notifications without exposing metadata fields", async () => {
    const notification = {
      id: "notification-1",
      season_id: "season-1",
      actor_user_id: "user-1",
      type: "season_join_request",
      status: "unread",
      title: "Season join request: Friday Sealed",
      body: "A user requested to join this season.",
      resource_type: "season_join_request",
      resource_id: "join-request-1",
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
    expect(result.items[0].title).toBe("Season join request: Friday Sealed");
    expect(result.items[0].metadata).toEqual({ seasonName: "Friday Sealed" });
  });
});
