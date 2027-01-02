import { readFileSync } from "node:fs";
import { useEffect } from "react";
import { useLocation, useNavigate, useNavigationType, type NavigationType } from "react-router-dom";
import { MemoryDataRouter } from "../dataRouter";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { holdAnswers } from "../heldAnswers";

import { loadSignInProfile } from "../../src/api/profile";
import { SANDBOX_OFFSET_STORAGE_KEY } from "../../src/app/sandboxClock";
import { useTimerAt } from "../../src/components/useTimerAt";
import { currentUnsavedChanges } from "../../src/components/useUnsavedChangesWarning";
import { PlayoffPage } from "../../src/features/playoffs/PlayoffViews";
import { AppRoutes } from "../../src/routes/AppRoutes";
import {
  browserCascadedValue,
  cascadedValue,
  cssRules,
  DESKTOP_VIEWPORT,
  inheritedValue,
  PHONE_VIEWPORT,
  shownText
} from "../cssCascade";
import { headingProblems } from "../headings";
import { switchTimeZone } from "../timeZone";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(
  roles: string[] = ["user"],
  timezone: string | null = null,
  permissions: string[] = []
): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: "Planeswalker",
      email_verified: true,
      disabled: false,
      global_roles: roles,
      permissions,
      timezone
    }
  });
}

function menuProfileResponse(seasonId = "season-1"): Response {
  return jsonResponse({
    profile: {
      id: "user-1",
      username: "planeswalker",
      display_name: "Planeswalker",
      avatar_url: null,
      selected_title: null,
      available_titles: [],
      current_season: {
        state: "current",
        season_id: seasonId,
        season_name: "Friday Sealed",
        allowed_set: null,
        allowed_set_display: null,
        start_date: null,
        deck_size: null,
        participant_limit: null,
        current_record: null,
        current_standing: null,
        current_win_rate: null,
        packs_remaining: null,
        opponent: null,
        message: null
      },
      league_stats: {
        career_wins: 0,
        career_losses: 0,
        career_win_rate: "0%",
        most_wins_in_a_season: 0,
        best_regular_season_finish: null,
        longest_win_streak: 0
      },
      playoff_stats: {
        appearances: 0,
        wins: 0,
        losses: 0,
        win_rate: "0%",
        championships: 0,
        best_playoff_finish: null
      },
      vault_summary: {
        cards_available: 0,
        unique_printings: 0,
        cards_available_display: "0 (0)",
        decks_created: 0,
        total_vault_value_display: "Not available"
      }
    }
  });
}

function notificationsResponse(): Response {
  return jsonResponse({
    items: [],
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function seasonEnvelope(
  role: "commissioner" | "member" | null = "commissioner",
  status = "draft"
): unknown {
  return {
    season: {
      id: "season-1",
      name: "Friday Sealed",
      status,
      selected_set: { id: "set-1", code: "fdn", name: "Foundations" },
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
      max_copies_per_card: null,
      active_participant_count: 2,
      pending_invite_count: 1,
      current_user_role: role,
      user_is_participant: role !== null,
      user_has_pending_invite: false,
      lifecycle_phase: status === "draft" ? "draft" : "regular_season",
      can_publish: status === "draft",
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null
    }
  };
}

function participantsResponse(canManage = true): unknown {
  return {
    items: [
      {
        id: "participant-1",
        user: { id: "user-1", username: "commish", display_name: "Commissioner" },
        role: "commissioner",
        status: "active",
        joined_via: "commissioner_action",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null,
        available_actions: []
      },
      {
        id: "participant-2",
        user: { id: "user-2", username: "member", display_name: "Member" },
        role: "member",
        status: "active",
        joined_via: "invite_acceptance",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null,
        available_actions: canManage ? ["remove"] : []
      }
    ],
    pending_invites: canManage
      ? [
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
        ]
      : [],
    capabilities: {
      can_invite_users: canManage,
      can_remove_participants: canManage
    },
    pagination: { limit: 50, offset: 0, has_more: false }
  };
}

function upcomingSeasonEnvelope(): unknown {
  const envelope = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
  return {
    season: {
      ...envelope.season,
      secondary_selected_set: { id: "set-2", code: "dft", name: "Draft Favorites" },
      secondary_selected_set_id: "set-2",
      season_pack_count: 12,
      secondary_season_pack_count: 4,
      include_commissioner_as_member: false,
      active_participant_count: 2,
      pending_invite_count: 1,
      lifecycle_phase: "scheduled",
      can_publish: false
    }
  };
}

function scheduleEnvelope(): unknown {
  return buildScheduleEnvelope("published");
}

function twoWeekScheduleEnvelope(firstMatchAgreedAt?: string): unknown {
  const envelope = buildScheduleEnvelope("published", undefined, undefined, firstMatchAgreedAt) as {
    schedule: Record<string, unknown>;
  };
  return {
    schedule: {
      ...envelope.schedule,
      // The server's labels; players see "Week 1" and "Week 2" (#686).
      rounds: [
        {
          id: "round-1",
          round_number: 1,
          label: "Round 1",
          round_start_date: "2026-06-06"
        },
        {
          id: "round-2",
          round_number: 2,
          label: "Round 2",
          round_start_date: "2026-06-13"
        }
      ],
      matches: [
        ...((envelope.schedule.matches as unknown[]) ?? []),
        {
          id: "match-2",
          round_number: 2,
          round_label: "Round 2",
          round_start_date: "2026-06-13",
          status: "scheduled",
          is_bye: false,
          is_main_table: false,
          player_one: {
            id: "user-1",
            username: "planeswalker",
            display_name: "Planeswalker"
          },
          player_two: {
            id: "user-2",
            username: "member",
            display_name: "Member"
          },
          bye_player: null,
          agreed_match_time_at: "2026-06-14T20:00:00Z",
          agreed_match_time_set_by_user_id: "user-2",
          result_summary: null
        }
      ]
    }
  };
}

// Week 3 starts on Saturday 2026-06-20.
function threeWeekScheduleEnvelope(): unknown {
  const envelope = twoWeekScheduleEnvelope() as {
    schedule: Record<string, unknown> & { matches: Array<Record<string, unknown>>; rounds: unknown[] };
  };
  const weekTwoMatch = envelope.schedule.matches.find((match) => match.round_number === 2);
  return {
    schedule: {
      ...envelope.schedule,
      rounds: [
        ...envelope.schedule.rounds,
        { id: "round-3", round_number: 3, label: "Round 3", round_start_date: "2026-06-20" }
      ],
      matches: [
        ...envelope.schedule.matches,
        {
          ...weekTwoMatch,
          id: "match-3",
          round_number: 3,
          round_label: "Round 3",
          round_start_date: "2026-06-20",
          agreed_match_time_at: null,
          agreed_match_time_set_by_user_id: null
        }
      ]
    }
  };
}

function draftScheduleEnvelope(playerOneName = "Planeswalker", playerTwoName = "Member"): unknown {
  return buildScheduleEnvelope("draft", playerOneName, playerTwoName);
}

function backendSelectedMainTableScheduleEnvelope(): unknown {
  const envelope = buildScheduleEnvelope("published") as { schedule: Record<string, unknown> };
  return {
    schedule: {
      ...envelope.schedule,
      matches: [
        {
          ...((envelope.schedule.matches as Array<Record<string, unknown>>)[0] ?? {}),
          is_main_table: false
        },
        {
          id: "match-2",
          round_number: 1,
          round_label: "Week 1",
          round_start_date: "2026-06-06",
          status: "scheduled",
          is_bye: false,
          is_main_table: true,
          player_one: {
            id: "user-3",
            username: "draft-fan",
            display_name: "Draft Fan"
          },
          player_two: {
            id: "user-4",
            username: "control-mage",
            display_name: "Control Mage"
          },
          bye_player: null,
          agreed_match_time_at: "2026-06-07T21:00:00Z",
          agreed_match_time_set_by_user_id: "user-3",
          result_summary: null
        }
      ]
    }
  };
}

function noMainTableScheduleEnvelope(): unknown {
  const envelope = buildScheduleEnvelope("published") as { schedule: Record<string, unknown> };
  return {
    schedule: {
      ...envelope.schedule,
      matches: (envelope.schedule.matches as Array<Record<string, unknown>>).map((match) => ({
        ...match,
        is_main_table: false
      }))
    }
  };
}

function buildScheduleEnvelope(
  status: "draft" | "published",
  playerOneName = "Planeswalker",
  playerTwoName = "Member",
  agreedMatchTimeAt: string | null = "2026-06-07T20:00:00Z",
  matchStatus: "cancelled" | "completed" | "forfeit" | "scheduled" = "scheduled"
): unknown {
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
          status: matchStatus,
          is_bye: false,
          is_main_table: true,
          player_one: {
            id: "user-1",
            username: playerOneName.toLowerCase().replace(/\s+/g, "-"),
            display_name: playerOneName
          },
          player_two: {
            id: "user-2",
            username: playerTwoName.toLowerCase().replace(/\s+/g, "-"),
            display_name: playerTwoName
          },
          bye_player: null,
          agreed_match_time_at: agreedMatchTimeAt,
          agreed_match_date:
            agreedMatchTimeAt === null
              ? null
              : new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(agreedMatchTimeAt)),
          agreed_match_time_set_by_user_id: "user-2",
          result_summary:
            matchStatus === "completed"
              ? {
                  status: "confirmed",
                  winner_user_id: "user-1",
                  player_one_game_wins: 2,
                  player_two_game_wins: 1,
                  display_text: "Planeswalker wins 2-1"
                }
              : null
        }
      ],
      validation: {
        is_valid: true,
        blockers: [],
        expected_rounds: 1,
        expected_pairings: 1
      },
      warnings: []
    }
  };
}

// Draft Fan sits out week 1 by default.
function byeMatchFixture(
  id = "match-bye",
  player = { id: "user-3", username: "draft-fan", display_name: "Draft Fan" }
): Record<string, unknown> {
  return {
    id,
    round_number: 1,
    round_label: "Week 1",
    round_start_date: "2026-06-06",
    status: "scheduled",
    is_bye: true,
    is_main_table: false,
    player_one: null,
    player_two: null,
    bye_player: player,
    agreed_match_time_at: null,
    agreed_match_time_set_by_user_id: null,
    result_summary: null
  };
}

function withWeekOneBye(envelope: unknown): unknown {
  const { schedule } = envelope as { schedule: Record<string, unknown> & { matches: unknown[] } };
  return { schedule: { ...schedule, matches: [...schedule.matches, byeMatchFixture()] } };
}

// A paragraph whose words are split by bold parts, matched as it reads.
function paragraph(text: string): HTMLElement {
  return screen.getByText((_content, element) => element?.tagName === "P" && element.textContent === text);
}

// The other player's entry, which this player answers (#738): the Result heading names who entered it, and its card
// what they entered.
async function findEntry(name: string, outcome: string): Promise<HTMLElement> {
  await screen.findByRole("heading", { name: `${name} entered the result` });
  return entryShown(name, outcome);
}

function entryShown(name: string, outcome: string): HTMLElement {
  expect(screen.getByRole("heading", { name: `${name} entered the result` })).toBeTruthy();
  return screen.getByText(outcome, { selector: ".psl-match-entry-result" });
}

// This player's own entry, waiting for the other player (#738).
async function findOwnEntry(outcome: string): Promise<HTMLElement> {
  await screen.findByText(outcome, { selector: ".psl-match-entry-result" });
  return ownEntryShown(outcome);
}

function ownEntryShown(outcome: string): HTMLElement {
  const card = screen.getByText(outcome, { selector: ".psl-match-entry-result" }).closest(".psl-match-entry") as HTMLElement;
  expect(within(card).getByText(/^You entered ·/)).toBeTruthy();
  return card;
}

// The Result panel, whatever its heading says (#733).
function resultPanel(): HTMLElement {
  const panel = document.getElementById("match-result-heading")?.closest("section");
  if (!panel) {
    throw new Error("No Result panel.");
  }
  return panel;
}

// The match band's status chip (#733).
function matchChip(): string | null | undefined {
  return document.querySelector(".psl-match-band .psl-match-mid .psl-season-status")?.textContent;
}

// What the Decks card says for a player with no deck link (#733).
function deckNote(player: string): string | null | undefined {
  return within(screen.getByRole("region", { name: "Decks" })).getByText(player).nextElementSibling?.textContent;
}

// The entry form's picked winner and score (#738): its radio values, or undefined while nothing is picked.
function pickedWinner(): string | undefined {
  return pickedRadio("Winner");
}

function pickedScore(): string | undefined {
  return pickedRadio(/^Score/);
}

function pickedRadio(group: string | RegExp): string | undefined {
  return (
    within(screen.getByRole("group", { name: group }))
      .getAllByRole<HTMLInputElement>("radio")
      .find((radio) => radio.checked)?.value ?? undefined
  );
}

// A match with no result yet answers 200 with no result (#740).
function noResultResponse(): Response {
  return jsonResponse({ locked_reason: null, result: null });
}

// The match page's standings (#733) answer here, so a test's ordered answers keep the page's other requests in order.
function answerStandings(): void {
  const pageFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).endsWith("/seasons/season-1/standings")
      ? jsonResponse(standingsEnvelope())
      : pageFetch(input, init)) as typeof fetch;
}

// An unanswered entry confirms itself when its week ends (#498).
const ENTRY_DEADLINE = "2026-06-08T04:00:00Z";
const ENTRY_DEADLINE_TEXT = "Mon, Jun 8, 12:00 AM EDT";
const ENTRY_VERSION = "2026-06-07T20:30:00.123456Z";

function matchResultEnvelope(
  status: "cancelled" | "confirmed" | "disputed" | "forfeit" | "pending",
  submissions: unknown[] = [],
  matchId = "match-1"
): unknown {
  const hasFinal = status === "confirmed" || status === "forfeit";
  return {
    result: {
      id: "result-1",
      match_id: matchId,
      status,
      winner_user_id: hasFinal ? "user-1" : null,
      player_one_game_wins: hasFinal ? 2 : null,
      player_two_game_wins: hasFinal ? (status === "forfeit" ? 0 : 1) : null,
      attempt_number: 1,
      auto_confirm_at: status === "pending" && submissions.length > 0 ? ENTRY_DEADLINE : null,
      submissions
    }
  };
}

function resultSubmissionEnvelope(note: string | null = "Close games.", overrides: Record<string, unknown> = {}): unknown {
  return {
    id: "submission-1",
    user_id: "user-1",
    kind: "entry",
    winner_user_id: "user-1",
    player_one_game_wins: 2,
    player_two_game_wins: 0,
    note,
    season_deck_id: "deck-1",
    season_deck_name: "Week One Tempo",
    has_deck: true,
    submitted_deck: null,
    submitted_at: "2026-06-07T20:30:00Z",
    updated_at: ENTRY_VERSION,
    ...overrides
  };
}

// Member (user-2) entered the result; the signed-in Planeswalker (user-1) answers it. Member's
// deck is hidden from them: no id or name, only that Member chose one (AID-400).
function memberEntry(overrides: Record<string, unknown> = {}): unknown {
  return resultSubmissionEnvelope("GG.", {
    id: "submission-2",
    user_id: "user-2",
    season_deck_id: null,
    season_deck_name: null,
    ...overrides
  });
}

function seasonDecksEnvelope(): unknown {
  return {
    decks: [
      {
        id: "deck-1",
        season_id: "season-1",
        owner_user_id: "user-1",
        name: "Week One Tempo",
        minimum_legal_card_count: 40,
        max_copies_per_card: null,
        card_count: 40,
        position: 1,
        created_at: "2026-06-01T12:00:00Z",
        updated_at: "2026-06-01T12:00:00Z"
      }
    ]
  };
}

function standingsEnvelope(): unknown {
  return {
    standings: [
      {
        rank: 1,
        member: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
        match_record: "1-0",
        game_wins: 2,
        total_points: 5,
        power_ranking: "-"
      },
      {
        rank: 2,
        member: { id: "user-2", username: "member", display_name: "Member" },
        match_record: "0-1",
        game_wins: 1,
        total_points: 1,
        power_ranking: "-"
      }
    ]
  };
}

function weekTwoStandingsEnvelope(): unknown {
  return {
    standings: [
      {
        rank: 1,
        member: { id: "user-2", username: "member", display_name: "Member" },
        match_record: "2-0",
        game_wins: 4,
        total_points: 10,
        power_ranking: "-"
      },
      {
        rank: 2,
        member: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
        match_record: "1-1",
        game_wins: 3,
        total_points: 6,
        power_ranking: "-"
      }
    ]
  };
}

function playoffBracketEnvelope(status: "draft" | "finalized" | "published" = "published"): unknown {
  const finalized = status === "finalized";
  const draft = status === "draft";
  return {
    playoff_bracket: {
      id: "bracket-1",
      season_id: "season-1",
      status,
      size: 4,
      schedule: {
        id: "playoff-schedule-1",
        season_id: "season-1",
        kind: "playoff",
        status: draft ? "draft" : "published",
        version: 1,
        published_at: draft ? null : "2026-09-05T12:00:00Z"
      },
      generated_at: "2026-09-01T12:00:00Z",
      generated_by_user_id: "user-1",
      published_at: draft ? null : "2026-09-05T12:00:00Z",
      published_by_user_id: draft ? null : "user-1",
      finalized_at: finalized ? "2026-09-20T12:00:00Z" : null,
      finalized_by_user_id: finalized ? "user-1" : null,
      reopened_at: null,
      reopened_by_user_id: null,
      champion_user_id: finalized ? "user-1" : null,
      seeds: [
        {
          id: "seed-1",
          seed_number: 1,
          user_id: "user-1",
          season_participant_id: "participant-1",
          final_place: finalized ? 1 : null,
          final_label: finalized ? "Champion" : null
        },
        {
          id: "seed-2",
          seed_number: 2,
          user_id: "user-2",
          season_participant_id: "participant-2",
          final_place: finalized ? 2 : null,
          final_label: finalized ? "Runner-up" : null
        }
      ],
      matches: [
        {
          id: "playoff-match-1",
          round_number: 2,
          match_number: 3,
          label: "Championship",
          bracket_stage: "championship",
          match_id: "match-5",
          player_one_seed_number: 1,
          player_one_user_id: "user-1",
          player_two_seed_number: 2,
          player_two_user_id: "user-2",
          winner_user_id: finalized ? "user-1" : null,
          loser_user_id: finalized ? "user-2" : null,
          winner_place: 1,
          loser_place: 2
        }
      ],
      warnings: []
    }
  };
}

function playInBracketEnvelope(): unknown {
  const seedUserIds = ["user-a", "user-b", "user-1", "user-c", "user-d", "user-e", "user-2"];
  const slot = (seedNumber: number | null) =>
    seedNumber === null ? [null, null] : [seedNumber, seedUserIds[seedNumber - 1]];
  const match = (
    matchNumber: number,
    roundNumber: number,
    label: string,
    bracketStage: string,
    playerOneSeed: number | null,
    playerTwoSeed: number | null,
    extra: Record<string, unknown> = {}
  ) => {
    const [playerOneSeedNumber, playerOneUserId] = slot(playerOneSeed);
    const [playerTwoSeedNumber, playerTwoUserId] = slot(playerTwoSeed);
    return {
      id: `playoff-match-${matchNumber}`,
      round_number: roundNumber,
      match_number: matchNumber,
      label,
      bracket_stage: bracketStage,
      match_id: playerOneUserId && playerTwoUserId ? `match-${matchNumber}` : null,
      player_one_seed_number: playerOneSeedNumber,
      player_one_user_id: playerOneUserId,
      player_two_seed_number: playerTwoSeedNumber,
      player_two_user_id: playerTwoUserId,
      winner_user_id: null,
      loser_user_id: null,
      winner_place: null,
      loser_place: null,
      ...extra
    };
  };
  const envelope = playoffBracketEnvelope("published") as { playoff_bracket: Record<string, unknown> };
  return {
    playoff_bracket: {
      ...envelope.playoff_bracket,
      size: 7,
      seeds: seedUserIds.map((userId, index) => ({
        id: `seed-${index + 1}`,
        seed_number: index + 1,
        user_id: userId,
        season_participant_id: `participant-${userId}`,
        final_place: null,
        final_label: null
      })),
      matches: [
        match(1, 1, "Play-in", "play_in", 6, 7, {
          winner_user_id: "user-2",
          loser_user_id: "user-e",
          loser_place: 7
        }),
        match(2, 2, "Quarterfinal 1", "championship", 3, 7),
        match(3, 2, "Quarterfinal 2", "championship", 4, 5),
        match(4, 3, "Semifinal 1", "championship", 1, null),
        match(5, 3, "Semifinal 2", "championship", 2, null),
        match(6, 4, "Championship", "championship", null, null, { winner_place: 1, loser_place: 2 }),
        match(7, 4, "3rd Place", "placement", null, null, { winner_place: 3, loser_place: 4 }),
        match(8, 4, "5th Place", "placement", null, null, { winner_place: 5, loser_place: 6 })
      ]
    }
  };
}

// The playoff page's reads, answered by address (#746); its actions take their answers in turn.
function playoffPageFetch({
  actions = [],
  brackets,
  role = "commissioner",
  snapshot = regularSeasonSnapshotEnvelope(),
  status = "active"
}: {
  actions?: Response[];
  brackets: Record<string, unknown>;
  role?: "commissioner" | "member";
  snapshot?: unknown;
  status?: string;
}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if ((init?.method ?? "GET") !== "GET") {
      const answer = actions.shift();
      if (answer) {
        return answer;
      }
    }
    if (url.endsWith("/auth/me")) {
      return verifiedUserResponse();
    }
    if (url.endsWith("/seasons/season-1")) {
      return jsonResponse(seasonEnvelope(role, status));
    }
    if (url.includes("/seasons/season-1/participants")) {
      return jsonResponse(participantsResponse(role === "commissioner"));
    }
    if (url.endsWith("/seasons/season-1/standings")) {
      return jsonResponse(standingsEnvelope());
    }
    if (url.endsWith("/regular-season")) {
      return jsonResponse(snapshot);
    }
    const bracket = brackets[/\/seasons\/season-1\/playoffs\/([^/]+)$/.exec(url)?.[1] ?? ""];
    if (bracket) {
      return jsonResponse(bracket);
    }
    throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${url}`);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

// The addresses and bodies of the actions the page sent, in order.
function playoffActions(fetchMock: ReturnType<typeof playoffPageFetch>): Array<[string, unknown]> {
  return fetchMock.mock.calls.flatMap(([input, init]): Array<[string, unknown]> =>
    (init?.method ?? "GET") === "GET"
      ? []
      : [[`${init?.method} ${String(input)}`, typeof init?.body === "string" ? JSON.parse(init.body) : undefined]]
  );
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
      ]
    },
    captured_at: "2026-09-05T12:05:00Z"
  };
}

function matchEnvelope(agreedTime: string | null, agreedDate: string | null = null): unknown {
  return {
    match: {
      id: "match-1",
      round_number: 1,
      // The server's label; players see "Week 1" (#686).
      round_label: "Round 1",
      round_start_date: "2026-06-06",
      status: "scheduled",
      is_bye: false,
      player_one: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
      player_two: { id: "user-2", username: "member", display_name: "Member" },
      bye_player: null,
      agreed_match_time_at: agreedTime,
      agreed_match_date: agreedDate,
      agreed_match_time_set_by_user_id: agreedTime === null && agreedDate === null ? null : "user-1"
    }
  };
}

// The match page for a participant whose match is still ahead, so results stay locked. The match's week starts on
// roundStartDate, which bounds the agreed date (#737).
function futureMatchFetchMock(agreedTime: string | null, profileZone: string | null, roundStartDate = "2026-06-06") {
  const schedule = buildScheduleEnvelope("published", "Planeswalker", "Member", agreedTime) as {
    schedule: { matches: Array<Record<string, unknown>>; rounds: Array<Record<string, unknown>> };
  };
  schedule.schedule.rounds[0].round_start_date = roundStartDate;
  schedule.schedule.matches[0].round_start_date = roundStartDate;
  return vi
    .fn()
    .mockResolvedValueOnce(verifiedUserResponse(["user"], profileZone))
    .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
    .mockResolvedValueOnce(jsonResponse(schedule))
    .mockResolvedValueOnce(noResultResponse());
}

function weeklySubmissionEnvelope(eligible = false): unknown {
  const pool = cardPoolEnvelope("user-1", "Planeswalker", 3) as {
    pool: {
      items: Array<{ card: unknown }>;
    };
  };
  return {
    submission: {
      week_number: 1,
      items: [{ card: pool.pool.items[0].card, finish: "foil", quantity: eligible ? 0 : 2 }],
      allowance: {
        week_number: 1,
        allowance_cards: 2,
        submitted_cards: eligible ? 0 : 2,
        remaining_cards: eligible ? 2 : 0,
        season_card_cap: 84,
        season_submitted_cards: eligible ? 20 : 84,
        season_remaining_cards: eligible ? 64 : 0,
        eligible,
        bye_cards: 0
      }
    }
  };
}

function cardPoolEnvelope(ownerId = "user-1", ownerName = "Planeswalker", quantity = 3): unknown {
  return {
    pool: {
      season_id: "season-1",
      owner: {
        id: ownerId,
        username: ownerName.toLowerCase(),
        display_name: ownerName
      },
      items: [
        {
          id: `entry-${ownerId}`,
          season_id: "season-1",
          owner_user_id: ownerId,
          card: {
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
            oracle_text: "When Helpful Hunter enters, gain 1 life.",
            image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" }
          },
          finish: "foil",
          quantity,
          updated_at: "2026-05-25T12:00:00Z"
        }
      ],
      pagination: { limit: 25, offset: 0, has_more: false }
    }
  };
}

// Each player's pool as cardPoolEnvelope builds it: `quantity` commons, and 7 of 16 packs earned.
function poolBreakdownEnvelope(
  quantities: Record<string, number> = { "user-1": 3, "user-2": 4 },
  packsEarned = 7
): unknown {
  return {
    players: Object.entries(quantities).map(([userId, quantity]) => ({
      user_id: userId,
      common: quantity,
      uncommon: 0,
      rare: 0,
      mythic: 0,
      total: quantity,
      packs_earned: packsEarned,
      season_pack_count: 16
    }))
  };
}

// Tests run in Week 1 unless they pin another date, so the Card Pool table starts on Week 1 (#514).
const POOL_BREAKDOWN_URL = "/api/v1/seasons/season-1/card-pool/breakdown?week=1";

// The Season page's answers by URL, so focus can reload any of them: today's standings lead with 2-0,
// the standings through an earlier week with 1-0.
function seasonPageResponse(url: string, schedule: unknown = twoWeekScheduleEnvelope()): Response {
  if (url.endsWith("/auth/me")) {
    return verifiedUserResponse();
  }
  if (url.endsWith("/seasons/season-1")) {
    return jsonResponse(seasonEnvelope("member", "scheduled"));
  }
  if (url.includes("/standings?week=")) {
    return jsonResponse(standingsEnvelope());
  }
  if (url.includes("/standings")) {
    return jsonResponse(weekTwoStandingsEnvelope());
  }
  if (url.includes("/schedule")) {
    return jsonResponse(schedule);
  }
  if (url.includes("/playoffs")) {
    return jsonResponse(playoffBracketEnvelope("published"));
  }
  if (url.includes("/card-pool/breakdown")) {
    return jsonResponse(poolBreakdownEnvelope());
  }
  if (url.includes("/card-pool/weekly-submission")) {
    return jsonResponse(weeklyAddStatusEnvelope());
  }
  if (url.endsWith("/decks/user-1")) {
    return jsonResponse(seasonDecksEnvelope());
  }
  throw new Error(`Unexpected request: ${url}`);
}

// The member's Weekly Add for stored week 2 (Week 1): 5 of 14 cards used, open until the next match starts.
function weeklyAddStatusEnvelope(): unknown {
  return {
    submission: {
      week_number: 2,
      items: [],
      allowance: {
        week_number: 2,
        allowance_cards: 14,
        submitted_cards: 5,
        remaining_cards: 9,
        season_card_cap: 84,
        season_submitted_cards: 5,
        season_remaining_cards: 79,
        eligible: true,
        bye_cards: 0,
        open_weeks: [{ week_number: 2, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 5 }],
        locked_weeks: []
      }
    }
  };
}

// The Season page's answers by URL for the redesign's tests (#704); a bracket of null answers "playoff_not_found".
function seasonPageFetch(
  answers: {
    breakdown?: unknown;
    bracket?: unknown;
    decks?: unknown;
    result?: unknown;
    schedule?: unknown;
    season?: unknown;
    standings?: unknown;
    submission?: unknown;
  } = {}
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/auth/me")) {
      return verifiedUserResponse();
    }
    if (url.endsWith("/seasons/season-1")) {
      return jsonResponse(answers.season ?? seasonEnvelope("member", "active"));
    }
    if (url.includes("/standings")) {
      return jsonResponse(answers.standings ?? standingsEnvelope());
    }
    if (url.includes("/schedule")) {
      return jsonResponse(answers.schedule ?? twoWeekScheduleEnvelope());
    }
    // The final's result, for a finished season's champion (#785).
    if (url.endsWith("/matches/match-5/result")) {
      return answers.result ? jsonResponse(answers.result) : noResultResponse();
    }
    if (url.includes("/playoffs")) {
      return answers.bracket
        ? jsonResponse(answers.bracket)
        : jsonResponse({ code: "playoff_not_found" }, { status: 404 });
    }
    if (url.includes("/card-pool/breakdown")) {
      return jsonResponse(answers.breakdown ?? poolBreakdownEnvelope());
    }
    if (url.includes("/card-pool/weekly-submission")) {
      return jsonResponse(answers.submission ?? weeklyAddStatusEnvelope());
    }
    if (url.endsWith("/decks/user-1")) {
      return jsonResponse(answers.decks ?? seasonDecksEnvelope());
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

// Your week's own requests (#704) answer here, so a test's ordered answers keep the page's own order: the Weekly
// Add's status and the member's decks, and the season again for the Weekly Add, as the season first answered.
// It returns a stop, for a test that leaves the page for one whose own requests it answers in order.
// The shell asks who is signed in as it opens and on each return to the tab (#941): answered apart from a test's queue,
// so a page's own refresh on focus keeps its place in it.
function answerSessionChecks(): void {
  const pageFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === "/api/v1/auth/me" ? verifiedUserResponse() : pageFetch(input, init)) as typeof fetch;
}

function answerYourWeek(): () => void {
  const pageFetch = globalThis.fetch;
  const seasonAnswers = new Map<string, Promise<string>>();
  let isAnswering = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!isAnswering) {
      return pageFetch(input, init);
    }
    if (url.includes("/card-pool/weekly-submission")) {
      return jsonResponse(weeklyAddStatusEnvelope());
    }
    if (/\/seasons\/[^/]+\/decks\/[^/]+$/.test(url)) {
      return jsonResponse(seasonDecksEnvelope());
    }
    if (/\/api\/v1\/seasons\/[^/?]+$/.test(url)) {
      const firstAnswer = seasonAnswers.get(url);
      if (firstAnswer) {
        return new Response(await firstAnswer, { headers: { "Content-Type": "application/json" } });
      }
      // Kept before it answers, so a second request made meanwhile waits for this one.
      const response = pageFetch(input, init);
      const answer = response.then((first) => first.clone().text());
      answer.catch(() => undefined);
      seasonAnswers.set(url, answer);
      return response;
    }
    return pageFetch(input, init);
  }) as typeof fetch;
  return () => {
    isAnswering = false;
  };
}

// The season fixture with some of its fields changed, such as its phase or the viewer's membership.
function seasonWith(fields: Record<string, unknown>, role: "commissioner" | "member" | null = "member"): unknown {
  const envelope = seasonEnvelope(role, "active") as { season: Record<string, unknown> };
  return { season: { ...envelope.season, weekly_add_current_week: 2, ...fields } };
}

// The page's one week picker (#693).
function seasonWeekValue(): string {
  return (screen.getByRole("combobox", { name: "Week" }) as HTMLSelectElement).value;
}

// Shows the Players table's Card pools view.
async function showCardPools(): Promise<HTMLElement> {
  const players = await screen.findByRole("region", { name: "Players" });
  await userEvent.click(within(players).getByRole("button", { name: "Card pools" }));
  return players;
}

function columnNames(table: HTMLElement): string[] {
  return within(table)
    .getAllByRole("columnheader")
    .map((header) => header.getAttribute("aria-label") ?? header.textContent ?? "");
}

// A players table cell's player name, without the You tag beside the viewer's own (#704).
function playerCellName(cell: HTMLElement): string | null {
  return cell.querySelector(".psl-season-player-name")?.textContent ?? cell.textContent;
}

type Look = [string | string[], string | undefined];

// Each [property, value] the element doesn't show on a screen this wide.
function wrongLooks(element: Element | null | undefined, wanted: Look[], viewport = DESKTOP_VIEWPORT): string[] {
  if (!element) {
    return ["no such element"];
  }
  return wanted.flatMap(([property, value]) => {
    const actual = browserCascadedValue(element, property, [], viewport);
    return actual === value ? [] : [`${String(property)}: ${actual}, wants ${value}`];
  });
}

// The text a 1440px desktop and a 390px phone draw.
function shown(element: Element): [string, string] {
  return [shownText(element, DESKTOP_VIEWPORT), shownText(element, PHONE_VIEWPORT)];
}

function part(element: Element, selector: string): HTMLElement {
  const found = element.querySelector<HTMLElement>(selector);
  if (!found) {
    throw new Error(`Nothing matches ${selector}.`);
  }
  return found;
}

// The match time picker's day buttons (#795), "Tuesday, December 15".
function dayButton(day: string): HTMLInputElement {
  return screen.getByRole("radio", { name: day }) as HTMLInputElement;
}

// Types a time that isn't one of its buttons, under Other time….
function typeTime(value: string): HTMLInputElement {
  if (!screen.queryByLabelText("Other time")) {
    fireEvent.click(screen.getByRole("radio", { name: "Other time…" }));
  }
  const field = screen.getByLabelText("Other time") as HTMLInputElement;
  fireEvent.change(field, { target: { value } });
  return field;
}

// The day and time it has picked, a typed time as its field holds it; null without one.
function pickedTime(): [string | null, string | null] {
  const picked = (group: string) => {
    const radio = within(screen.getByRole("radiogroup", { name: group })).queryByRole("radio", { checked: true });
    return radio && (radio.getAttribute("aria-label") ?? radio.closest("label")?.textContent?.replace(/\s/g, " ") ?? null);
  };
  const typed = screen.queryByLabelText("Other time") as HTMLInputElement | null;
  return [picked("Day"), typed ? typed.value : picked("Time")];
}

// The lines of the picker's summary, or of the agreed card.
function timeLines(): Array<string | undefined> {
  return [...part(document.body, ".psl-match-when").children].map((line) => line.textContent?.replace(/\s/g, " "));
}

// A phone-width screen, as matchMedia answers it.
function onPhone(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    addEventListener: () => undefined,
    matches: query === "(max-width: 768px)",
    media: query,
    removeEventListener: () => undefined
  }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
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

function renderAt(path: string, onPathChange?: PathChangeHandler) {
  const initialEntries = [path];
  return render(
    <MemoryDataRouter initialEntries={initialEntries}>
      {onPathChange ? <PathRecorder onPathChange={onPathChange} /> : null}
      <AppRoutes />
    </MemoryDataRouter>
  );
}

// renderAt with a stand-in for a link or a history entry: goTo(path) navigates in place, so a page that stays on
// the route stays mounted.
function renderWithNavigation(path: string, onPathChange?: PathChangeHandler): (nextPath: string) => void {
  let navigateTo: (nextPath: string) => void = () => undefined;
  function NavigationHandle() {
    const navigate = useNavigate();
    navigateTo = (nextPath) => void navigate(nextPath);
    return null;
  }
  render(
    <MemoryDataRouter initialEntries={[path]}>
      <NavigationHandle />
      {onPathChange ? <PathRecorder onPathChange={onPathChange} /> : null}
      <AppRoutes />
    </MemoryDataRouter>
  );
  return (nextPath) => act(() => navigateTo(nextPath));
}

// The same fixture for season-2, with its own card or deck name, so one season's data can't pass for the other's.
function forSeasonTwo(envelope: unknown, name: string, seasonTwoName: string): unknown {
  return JSON.parse(JSON.stringify(envelope).replaceAll("season-1", "season-2").replaceAll(name, seasonTwoName));
}

type PathChangeHandler = (path: string, navigationType: NavigationType) => void;

function PathRecorder({ onPathChange }: { onPathChange: PathChangeHandler }) {
  const location = useLocation();
  const navigationType = useNavigationType();

  useEffect(() => {
    onPathChange(`${location.pathname}${location.search}${location.hash}`, navigationType);
  }, [location.hash, location.pathname, location.search, navigationType, onPathChange]);

  return null;
}

function expectSeasonInfoValue(container: HTMLElement, label: string, value: string): void {
  const item = within(container).getByText(label).closest(".psl-season-info-item");
  expect(item).not.toBeNull();
  expect(within(item as HTMLElement).getByText(value)).toBeTruthy();
}

// The schedule fixtures start on Saturday 2026-06-06, so the Season page's current week depends on the date
// (#514): every test runs on Monday of Week 1 (Eastern) unless it pins its own. Only Date is faked, so
// Testing Library's polling keeps running.
const WEEK_ONE_NOW = "2026-06-08T16:00:00Z";
// The Season page's reload on return reads the season, then the rest, and its pools after it: on a slow runner that
// can pass Testing Library's one-second wait (#942).
const RELOAD_WAIT = { timeout: 3_000 };

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(WEEK_ONE_NOW), toFake: ["Date"] });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

// One rule's body in app.css, from its selector line to its closing brace.
function seasonPageCssRule(selector: string): string {
  const styles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");
  return styles.split(`\n${selector} {\n`)[1]?.split("\n}")[0] ?? "";
}

describe("season routes", () => {
  it("titles the season page Season while the season loads and after, with its name in the header band (#687, #704)", async () => {
    let answerSeason: () => void = () => undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/seasons/season-1")) {
        await new Promise<void>((resolve) => {
          answerSeason = resolve;
        });
      }
      return seasonPageResponse(url);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    const title = within(mainNavigation).getByRole("heading", { level: 1 });
    expect(title.textContent).toBe("Season");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/seasons/season-1", expect.anything());
    });
    expect(title.textContent).toBe("Season");

    answerSeason();

    expect(await screen.findByRole("heading", { level: 2, name: "Friday Sealed" })).toBeTruthy();
    expect(title.textContent).toBe("Season");
    expect(within(mainNavigation).getAllByRole("heading", { level: 1 })).toEqual([title]);
    // One line, cut short with an ellipsis: a long season name cannot change the title's height.
    const titleRule = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n").split("\n.psl-navbar-page-title {\n")[1];
    expect(titleRule.split("\n}")[0]).toContain("white-space: nowrap;");
  });

  it.each([
    ["/seasons/season-1/playoffs/bracket-1", "member", "published", "Playoff bracket"],
    ["/seasons/season-1/playoffs/bracket-1", "commissioner", "draft", "Playoff bracket"],
    ["/seasons/season-1/playoffs/bracket-1", "member", "draft", "The bracket isn't out yet"],
    ["/seasons/season-1/playoffs/bracket-1/regular-season", "member", "published", "Final standings"]
  ] as const)(
    "shows %s's band and tabs in place while its data loads, and keeps them once loaded, for a %s with a %s bracket (#687)",
    async (path, role, bracketStatus, name) => {
      let answerData: () => void = () => undefined;
      const dataHeld = new Promise<void>((resolve) => {
        answerData = resolve;
      });
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/auth/me")) {
          return role === "commissioner" ? verifiedUserResponse(["playoffs.write"]) : verifiedUserResponse();
        }
        await dataHeld;
        if (url.endsWith("/seasons/season-1")) {
          return jsonResponse(seasonEnvelope(role, "active"));
        }
        if (url.includes("/seasons/season-1/participants")) {
          return jsonResponse(participantsResponse(role === "commissioner"));
        }
        if (url.endsWith("/playoffs/bracket-1/regular-season")) {
          return jsonResponse(regularSeasonSnapshotEnvelope());
        }
        if (url.endsWith("/playoffs/bracket-1")) {
          return jsonResponse(playoffBracketEnvelope(bracketStatus));
        }
        if (url.endsWith("/seasons/season-1/standings")) {
          return jsonResponse(standingsEnvelope());
        }
        throw new Error(`Unexpected request: ${url}`);
      }) as unknown as typeof fetch;

      renderAt(path);

      const tabs = await screen.findByRole("navigation", { name: "Playoffs" });
      expect(headingProblems()).toEqual([]);
      // The loaded page's places: the band, the tabs, then what is still loading and its words for screen readers.
      const page = tabs.parentElement as HTMLElement;
      const parts = () => Array.from(page.children, (part) => part.className);
      expect(parts()).toEqual(["box psl-season-band", "psl-playoff-tabs", "psl-playoff-loading", "is-sr-only"]);
      const isRegularSeason = path.endsWith("/regular-season");
      const tabNames = () => within(tabs).getAllByRole("link").map((tab) => tab.textContent);
      expect(tabNames()).toEqual(isRegularSeason ? ["Bracket", "Regular season"] : ["Bracket"]);
      expect(within(tabs).getByRole("link", { current: "page" }).textContent).toBe(
        isRegularSeason ? "Regular season" : "Bracket"
      );

      answerData();

      expect(await screen.findByRole("heading", { level: 2, name })).toBeTruthy();
      expect(parts().slice(0, 2)).toEqual(["box psl-season-band", "psl-playoff-tabs"]);
      expect(within(page.children[0] as HTMLElement).getByRole("heading", { level: 2, name: "Friday Sealed" })).toBeTruthy();
      // The same tabs, in place. A draft has no Regular season yet.
      expect(screen.getByRole("navigation", { name: "Playoffs" })).toBe(tabs);
      expect(tabNames()).toEqual(bracketStatus === "draft" ? ["Bracket"] : ["Bracket", "Regular season"]);
      expect(headingProblems()).toEqual([]);
    }
  );

  it("shows the match page's heading while the match loads, then fills in the players in place (#687)", async () => {
    let answerData: () => void = () => undefined;
    const dataHeld = new Promise<void>((resolve) => {
      answerData = resolve;
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) {
        return verifiedUserResponse();
      }
      await dataHeld;
      if (url.endsWith("/seasons/season-1")) {
        return jsonResponse(seasonEnvelope("member", "active"));
      }
      if (url.includes("/seasons/season-1/schedule")) {
        return jsonResponse(scheduleEnvelope());
      }
      // The result panel's own requests do not matter here.
      return noResultResponse();
    }) as unknown as typeof fetch;

    renderAt("/seasons/season-1/matches/match-1");

    // The route's part of the title first: the players' names fill the same heading once the match loads.
    const heading = await screen.findByRole("heading", { level: 2, name: "Match details" });
    expect(heading.parentElement?.className).toBe("psl-match-shell");
    expect(headingProblems()).toEqual([]);

    answerData();

    await waitFor(() => {
      expect(heading.textContent).toBe("Planeswalker vs Member");
    });
    expect(screen.getByRole("heading", { level: 2, name: "Planeswalker vs Member" })).toBe(heading);
    expect(headingProblems()).toEqual([]);
  });

  it("redirects the removed season search route to the home page", async () => {
    const paths: string[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(menuProfileResponse())
      .mockResolvedValueOnce(notificationsResponse())
      // Home's season band reads the schedule, the season's phase and its bracket, in that order (#742).
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "season_not_found", message: "Season not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons", (path) => paths.push(path));

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/home");
    });
    expect(screen.queryByLabelText("Search seasons")).toBeNull();
    expect(screen.queryByRole("button", { name: "Search seasons" })).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(6);
    });
    expect(fetchMock.mock.calls.slice(3).map(([url]) => url)).toEqual([
      "/api/v1/seasons/season-1/schedule?view=published",
      "/api/v1/seasons/season-1",
      "/api/v1/seasons/season-1/playoffs"
    ]);
  });

  it("keeps the season page blank until critical panels can paint together", async () => {
    let resolveStandings: (response: Response) => void = () => undefined;
    let resolvePoolBreakdown: (response: Response) => void = () => undefined;
    const standingsPromise = new Promise<Response>((resolve) => {
      resolveStandings = resolve;
    });
    const poolBreakdownPromise = new Promise<Response>((resolve) => {
      resolvePoolBreakdown = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockReturnValueOnce(standingsPromise)
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockReturnValueOnce(poolBreakdownPromise);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerYourWeek();

    renderAt("/seasons/season-1");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1",
        expect.objectContaining({ credentials: "include" })
      );
    });
    expect(document.querySelector(".psl-season-page")).toBeNull();
    expect(screen.queryByRole("region", { name: "Players" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Week 1 matches" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Your week" })).toBeNull();

    await act(async () => {
      resolveStandings(jsonResponse(standingsEnvelope()));
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(POOL_BREAKDOWN_URL, expect.objectContaining({ credentials: "include" }));
    });
    expect(document.querySelector(".psl-season-page")).toBeNull();
    expect(screen.queryByRole("region", { name: "Players" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Week 1 matches" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Your week" })).toBeNull();

    await act(async () => {
      resolvePoolBreakdown(jsonResponse(poolBreakdownEnvelope()));
    });

    expect(await screen.findByRole("region", { name: "Players" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Week 1 matches" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Your week" })).toBeTruthy();
    // The top bar's title is the page's one h1; Players sits beside the week's matches (#684).
    expect(headingProblems()).toEqual([]);
    expect(screen.getByRole("heading", { level: 2, name: "Players" })).toBeTruthy();
  });

  it("loads the week's pool breakdown in one request, and no participants or whole pools", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(
        jsonResponse({
          players: [
            {
              user_id: "user-2",
              common: 5,
              uncommon: 4,
              rare: 2,
              mythic: 1,
              total: 13,
              packs_earned: 8,
              season_pack_count: 16
            },
            {
              user_id: "user-1",
              common: 3,
              uncommon: 0,
              rare: 1,
              mythic: 0,
              total: 5,
              packs_earned: 9,
              season_pack_count: 16
            }
          ]
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    const breakdown = within(poolRegion).getByRole("table", { name: "Pool rarity breakdown" });
    // Packs earned of the season's, Common, Uncommon, Rare, Mythic, Total, in League Table order.
    expect(
      within(breakdown)
        .getAllByRole("row")
        .slice(1)
        .map((row) => [
          playerCellName(within(row).getByRole("rowheader")),
          ...within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent)
        ])
    ).toEqual([
      ["Planeswalker", "9 / 16", "3", "0", "1", "0", "5"],
      ["Member", "8 / 16", "5", "4", "2", "1", "13"]
    ]);
    const requestedUrls = fetchMock.mock.calls.map(([url]) => url as string);
    expect(requestedUrls.filter((url) => url.includes("/card-pool/breakdown"))).toEqual([POOL_BREAKDOWN_URL]);
    expect(requestedUrls.some((url) => url.includes("/participants"))).toBe(false);
  });

  it("leaves a player the breakdown does not list out of the pool table", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope({ "user-1": 3 })));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    expect(within(poolRegion).getByRole("row", { name: /Planeswalker/ })).toBeTruthy();
    expect(within(poolRegion).queryByRole("row", { name: /Member/ })).toBeNull();
    expect(within(poolRegion).queryByText("We could not load pool breakdown.")).toBeNull();
  });

  it("does not request the next season's pools with the previous season's roster", async () => {
    let goTo: (path: string) => void = () => undefined;
    function NavigationHandle() {
      const navigate = useNavigate();
      goTo = (path) => void navigate(path);
      return null;
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockImplementation((url: string) =>
        url.includes("/seasons/season-2")
          ? new Promise<Response>(() => undefined)
          : Promise.resolve(jsonResponse(poolBreakdownEnvelope()))
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const requestedUrls = () => fetchMock.mock.calls.map(([url]) => url as string);

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-1"]}>
        <NavigationHandle />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await showCardPools();

    act(() => goTo("/seasons/season-2"));

    await waitFor(() => {
      expect(
        requestedUrls().some(
          (url) => url.includes("/seasons/season-2") && !url.includes("/card-pool")
        )
      ).toBe(true);
    });
    expect(requestedUrls().filter((url) => url.includes("/seasons/season-2/card-pool/breakdown"))).toEqual(
      []
    );
  });

  it("keeps the next season blank until its own pools load when the previous pools settle mid-switch", async () => {
    let goTo: (path: string) => void = () => undefined;
    function NavigationHandle() {
      const navigate = useNavigate();
      goTo = (path) => void navigate(path);
      return null;
    }
    let releaseSeasonOneBreakdown: () => void = () => undefined;
    const heldSeasonOneBreakdown = new Promise<Response>((resolve) => {
      releaseSeasonOneBreakdown = () => resolve(jsonResponse(poolBreakdownEnvelope()));
    });
    const seasonTwo = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockReturnValueOnce(heldSeasonOneBreakdown)
      .mockImplementationOnce(() => {
        // Season 1's pools settle after season 2's loader has started, before React re-renders.
        releaseSeasonOneBreakdown();
        return Promise.resolve(
          jsonResponse({ ...seasonTwo, season: { ...seasonTwo.season, id: "season-2" } })
        );
      })
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockImplementation(() => new Promise<Response>(() => undefined));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const requestedUrls = () => fetchMock.mock.calls.map(([url]) => url as string);

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-1"]}>
        <NavigationHandle />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await waitFor(() => {
      expect(requestedUrls().filter((url) => url.includes("/seasons/season-1/card-pool/breakdown"))).toHaveLength(1);
    });

    // act() flushes effects and re-renders in one pass, which hides the race; let React schedule normally.
    const reactGlobals = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = reactGlobals.IS_REACT_ACT_ENVIRONMENT;
    reactGlobals.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      goTo("/seasons/season-2");
      await waitFor(() => {
        expect(requestedUrls().some((url) => url.includes("/seasons/season-2/card-pool/breakdown"))).toBe(
          true
        );
      });
      expect(screen.queryByRole("heading", { name: "Players" })).toBeNull();
    } finally {
      reactGlobals.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    }
  });

  it("keeps the season page when the week-one pool breakdown cannot load", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockRejectedValue(new Error("pool unavailable"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    expect(await within(poolRegion).findByText("We could not load pool breakdown.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Players" })).toBeTruthy();
    expect(screen.queryByText("We could not load this season.")).toBeNull();
  });

  it("gives the page one week picker that opens on the current week, with earlier weeks' own standings (#693)", async () => {
    // Monday of Week 2 (#514). The Weekly Add is still on stored week 2, Week 1 (#451), and the card pools
    // open on the current week all the same (AID-420).
    vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
    const fetchMock = vi.fn((url: string) => Promise.resolve().then(() => seasonPageResponse(url)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const breakdownRequests = () =>
      fetchMock.mock.calls.filter(([url]) => (url as string).includes("/card-pool/breakdown")).length;

    renderAt("/seasons/season-1");

    const players = await screen.findByRole("region", { name: "Players" });
    const week = screen.getByRole("combobox", { name: "Week" }) as HTMLSelectElement;

    expect(screen.queryByRole("navigation", { name: "Season sections" })).toBeNull();
    expect(screen.queryByText("Season week")).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask the Commissioner" })).toBeNull();
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(week.value).toBe("round-2");
    expect(within(screen.getByRole("region", { name: "Week 2 matches" })).getByLabelText("Week 2 pairings")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/card-pool/breakdown?week=2",
      expect.objectContaining({ credentials: "include" })
    );
    // The current week shows the current standings, with no request of its own.
    expect(within(players).getByText("2-0")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => (url as string).includes("/standings?week="))).toBe(false);
    const breakdownRequestsBefore = breakdownRequests();

    await userEvent.selectOptions(week, "round-1");

    // An earlier week, Week 1 included, shows the standings through that week, not today's.
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/standings?week=1",
        expect.objectContaining({ credentials: "include" })
      );
    });
    expect(await within(players).findByText("1-0")).toBeTruthy();
    expect(within(players).queryByText("2-0")).toBeNull();
    expect(screen.getByText("Jun 6 – Jun 12")).toBeTruthy();
    expect(within(players).getByText("As of week 1")).toBeTruthy();
    // The matches and the card pools follow the same week.
    expect(screen.getByRole("region", { name: "Week 1 matches" })).toBeTruthy();
    await waitFor(() => {
      expect(breakdownRequests()).toBe(breakdownRequestsBefore + 1);
    });

    await userEvent.selectOptions(week, "round-2");

    expect(await within(players).findByText("2-0")).toBeTruthy();
    expect(within(players).queryByText("1-0")).toBeNull();
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/standings?week="))).toHaveLength(1);
  });

  it("loads the picked week's card pools (#499)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(twoWeekScheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope({ "user-1": 5, "user-2": 6 })));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerYourWeek();

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    expect(within(within(poolRegion).getByRole("row", { name: /Planeswalker/ })).getAllByText("3").length).toBeGreaterThan(0);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-2");

    await waitFor(() => {
      expect(
        within(within(poolRegion).getByRole("row", { name: /Planeswalker/ })).getAllByText("5").length
      ).toBeGreaterThan(0);
    });
    // Each week asks for that week's pools (#499).
    expect(
      fetchMock.mock.calls.map(([url]) => url as string).filter((url) => url.includes("/card-pool/breakdown"))
    ).toEqual([POOL_BREAKDOWN_URL, "/api/v1/seasons/season-1/card-pool/breakdown?week=2"]);
    expect(screen.getByText("Jun 13 – Jun 19")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => (url as string).includes("/standings?week="))).toBe(false);
  });

  it("lists every League Table player in every Card Pool week, in League Table order", async () => {
    const standings = standingsEnvelope() as { standings: Array<Record<string, unknown>> };
    // Draft Fan leads the table and has no match in Week 1.
    standings.standings.unshift({
      rank: 1,
      member: { id: "user-3", username: "draft-fan", display_name: "Draft Fan" },
      match_record: "2-0",
      game_wins: 4,
      total_points: 10,
      power_ranking: "-"
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standings))
      .mockResolvedValueOnce(jsonResponse(twoWeekScheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockImplementation(() =>
        Promise.resolve(jsonResponse(poolBreakdownEnvelope({ "user-1": 3, "user-2": 4, "user-3": 5 })))
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    const playerNames = () =>
      within(within(poolRegion).getByRole("table", { name: "Pool rarity breakdown" }))
        .queryAllByRole("rowheader")
        .map(playerCellName);
    expect(playerNames()).toEqual(["Draft Fan", "Planeswalker", "Member"]);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-2");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/breakdown?week=2",
        expect.objectContaining({ credentials: "include" })
      );
    });
    await waitFor(() => {
      expect(playerNames()).toEqual(["Draft Fan", "Planeswalker", "Member"]);
    });
  });

  it("reloads the Card Pool table when the Season page regains focus", async () => {
    let poolLoads = 0;
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve().then(() => {
        if (url.includes("/card-pool/breakdown")) {
          poolLoads += 1;
          return jsonResponse(poolBreakdownEnvelope({ "user-1": poolLoads === 1 ? 3 : 17, "user-2": 4 }));
        }
        return seasonPageResponse(url, scheduleEnvelope());
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const poolRequests = () => fetchMock.mock.calls.map(([url]) => url).filter((url) => url.includes("/card-pool/breakdown"));

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    const planeswalkerRow = () => within(poolRegion).getByRole("row", { name: /Planeswalker/ });
    expect(within(planeswalkerRow()).getAllByText("3").length).toBeGreaterThan(0);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(within(planeswalkerRow()).getAllByText("17").length).toBeGreaterThan(0);
    });
    expect(poolRequests()).toEqual([POOL_BREAKDOWN_URL, POOL_BREAKDOWN_URL]);
  });

  it("moves the tables without a picked week to a week that started while the page was in the background", async () => {
    // Monday of Week 2 of three.
    vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
    let standingsLoads = 0;
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve().then(() => {
        if (url.endsWith("/standings")) {
          standingsLoads += 1;
          // A Week 2 result is confirmed while the page is in the background.
          return jsonResponse(standingsLoads === 1 ? standingsEnvelope() : weekTwoStandingsEnvelope());
        }
        return seasonPageResponse(url, threeWeekScheduleEnvelope());
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const requests = (part: string) => fetchMock.mock.calls.map(([url]) => url).filter((url) => url.includes(part));

    renderAt("/seasons/season-1");

    const players = await screen.findByRole("region", { name: "Players" });
    expect(seasonWeekValue()).toBe("round-2");
    expect(within(players).getByText("1-0")).toBeTruthy();

    // Week 3 starts, then the player comes back to the page.
    vi.setSystemTime(new Date("2026-06-20T16:00:00Z"));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(seasonWeekValue()).toBe("round-3");
    });
    // The current standings and the schedule reload, so the result confirmed since shows up.
    expect(await within(players).findByText("2-0")).toBeTruthy();
    expect(requests("/schedule")).toHaveLength(2);
    expect(requests("/standings")).toEqual(["/api/v1/seasons/season-1/standings", "/api/v1/seasons/season-1/standings"]);
    await waitFor(() => {
      expect(requests("/card-pool/breakdown")).toEqual([
        "/api/v1/seasons/season-1/card-pool/breakdown?week=2",
        "/api/v1/seasons/season-1/card-pool/breakdown?week=3"
      ]);
    });
    expect(screen.getByRole("region", { name: "Week 3 matches" })).toBeTruthy();
  });

  it("keeps a picked week when another week starts while the page is in the background", async () => {
    // Monday of Week 2 of three.
    vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
    let season = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
    globalThis.fetch = vi.fn((url: string) =>
      Promise.resolve().then(() =>
        url.endsWith("/seasons/season-1") ? jsonResponse(season) : seasonPageResponse(url, threeWeekScheduleEnvelope())
      )
    ) as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    await screen.findByRole("region", { name: "Players" });
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-1");
    vi.setSystemTime(new Date("2026-06-20T16:00:00Z"));
    // A third player joined meanwhile: the season reloads on return too (#942), and the picked week stays.
    season = { season: { ...season.season, active_participant_count: 3 } };
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(
      await screen.findByText("Foundations · 3 players · Jun 6 – Aug 29, playoffs from Sep 5", undefined, RELOAD_WAIT)
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "Week 1 matches" })).toBeTruthy();
    expect(seasonWeekValue()).toBe("round-1");
  });

  it("shows a Weekly Add saved elsewhere when the player comes back to the Season page", async () => {
    let poolLoads = 0;
    const responseFor = (url: string): unknown => {
      if (url.endsWith("/auth/me")) {
        return {
          user: {
            id: "user-1",
            email: "player@example.test",
            username: "planeswalker",
            display_name: "Planeswalker",
            email_verified: true,
            disabled: false,
            global_roles: ["user"],
            timezone: null
          }
        };
      }
      if (url.includes("/card-pool/breakdown")) {
        poolLoads += 1;
        // The second visit comes after a 14-card Weekly Add.
        return poolBreakdownEnvelope({ "user-1": poolLoads === 1 ? 3 : 17, "user-2": 4 });
      }
      if (url.includes("/standings")) {
        return standingsEnvelope();
      }
      if (url.includes("/schedule")) {
        return scheduleEnvelope();
      }
      if (url.includes("/playoffs")) {
        return playoffBracketEnvelope("published");
      }
      if (url.endsWith("/seasons/season-1")) {
        return seasonEnvelope("member", "scheduled");
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    globalThis.fetch = vi.fn((url: string) =>
      Promise.resolve().then(() => jsonResponse(responseFor(url)))
    ) as unknown as typeof fetch;
    const planeswalkerRow = async () =>
      within(await showCardPools()).getByRole("row", { name: /Planeswalker/ });

    const firstVisit = renderAt("/seasons/season-1");
    expect(within(await planeswalkerRow()).getAllByText("3").length).toBeGreaterThan(0);
    firstVisit.unmount();

    renderAt("/seasons/season-1");

    expect(within(await planeswalkerRow()).getAllByText("17").length).toBeGreaterThan(0);
  });

  it("never shows a week's Card Pool numbers under another week that is loading or cannot load", async () => {
    let rejectWeekTwo: (error: Error) => void = () => undefined;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(twoWeekScheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope({ "user-1": 3, "user-2": 4 }, 7)))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((_resolve, reject) => {
            rejectWeekTwo = reject;
          })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerYourWeek();

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    expect(within(within(poolRegion).getByRole("row", { name: /Planeswalker/ })).getByText("7 / 16")).toBeTruthy();
    const weekOneNumbersShown = () =>
      within(poolRegion).queryByRole("row", { name: /Planeswalker/ }) !== null ||
      within(poolRegion).queryAllByText("7 / 16").length > 0;

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-2");

    // Week 2 is loading: its own state, not Week 1's numbers.
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/breakdown?week=2",
        expect.objectContaining({ credentials: "include" })
      );
    });
    expect(weekOneNumbersShown()).toBe(false);
    expect(within(poolRegion).getByRole("status").textContent).toBe("Loading the card pools for this week…");

    await act(async () => {
      rejectWeekTwo(new Error("pool unavailable"));
    });

    expect(await within(poolRegion).findByText("We could not load pool breakdown.")).toBeTruthy();
    expect(weekOneNumbersShown()).toBe(false);
    expect(within(poolRegion).queryByRole("status")).toBeNull();
  });

  it("keeps a week's Card Pool numbers, with the warning, when its refresh cannot load", async () => {
    let poolLoads = 0;
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve().then(() => {
        if (url.includes("/card-pool/breakdown")) {
          poolLoads += 1;
          if (poolLoads > 1) {
            throw new Error("pool unavailable");
          }
          return jsonResponse(poolBreakdownEnvelope({ "user-1": 3, "user-2": 4 }, 7));
        }
        return seasonPageResponse(url);
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    expect(await within(poolRegion).findByText("We could not load pool breakdown.")).toBeTruthy();
    const planeswalkerRow = within(poolRegion).getByRole("row", { name: /Planeswalker/ });
    expect(within(planeswalkerRow).getByText("7 / 16")).toBeTruthy();
    expect(within(planeswalkerRow).getAllByText("3").length).toBeGreaterThan(0);
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/card-pool/breakdown"))).toHaveLength(2);
  });

  it("reloads the Card Pool numbers when a Weekly Add window saves this season's pool", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(twoWeekScheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope({ "user-1": 3, "user-2": 4 }, 7)))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope({ "user-1": 5, "user-2": 4 }, 9)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerYourWeek();

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    const planeswalkerRow = () => within(poolRegion).getByRole("row", { name: /Planeswalker/ });
    await waitFor(() => expect(within(planeswalkerRow()).getByText("7 / 16")).toBeTruthy());
    const weeklyAddWindow = new BroadcastChannel("psl");
    onTestFinished(() => weeklyAddWindow.close());
    weeklyAddWindow.postMessage({ deckIds: [], from: "weekly-add-window", seasonId: "season-1", type: "season-pool-changed" });

    await waitFor(() => expect(within(planeswalkerRow()).getByText("9 / 16")).toBeTruthy());
    expect(fetchMock.mock.calls.filter(([url]) => (url as string).includes("/card-pool/breakdown"))).toHaveLength(2);
  });

  it("keeps the picked week's Card Pool numbers when the last week's refresh lands late", async () => {
    let resolveWeekOneRefresh: (response: Response) => void = () => undefined;
    let poolLoads = 0;
    const fetchMock = vi.fn((url: string) => {
      if (!url.includes("/card-pool/breakdown")) {
        return Promise.resolve().then(() => seasonPageResponse(url));
      }
      poolLoads += 1;
      if (poolLoads === 2) {
        return new Promise<Response>((resolve) => {
          resolveWeekOneRefresh = resolve;
        });
      }
      return Promise.resolve(
        jsonResponse(
          poolLoads === 1
            ? poolBreakdownEnvelope({ "user-1": 3, "user-2": 4 }, 7)
            : poolBreakdownEnvelope({ "user-1": 11, "user-2": 12 }, 9)
        )
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const poolRegion = await showCardPools();
    const planeswalkerRow = () => within(poolRegion).getByRole("row", { name: /Planeswalker/ });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(poolLoads).toBe(2));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-2");
    await waitFor(() => {
      expect(within(planeswalkerRow()).getByText("9 / 16")).toBeTruthy();
    });

    await act(async () => {
      resolveWeekOneRefresh(jsonResponse(poolBreakdownEnvelope({ "user-1": 5, "user-2": 6 }, 8)));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(planeswalkerRow()).getByText("9 / 16")).toBeTruthy();
    expect(within(planeswalkerRow()).getAllByText("11").length).toBeGreaterThan(0);
    expect(within(poolRegion).queryByText("8 / 16")).toBeNull();
    expect(within(poolRegion).queryByText("5")).toBeNull();
  });

  it("never shows another week's standings under the picked week while its own load, fail or come back (#704)", async () => {
    // Monday of Week 2: today's standings lead with Member's 2-0.
    vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
    const heldWeekOne: Array<{ reject: (error: Error) => void; resolve: (response: Response) => void }> = [];
    globalThis.fetch = vi.fn((url: string) =>
      url.includes("/standings?week=1")
        ? new Promise<Response>((resolve, reject) => {
            heldWeekOne.push({ reject, resolve });
          })
        : Promise.resolve().then(() => seasonPageResponse(url))
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/seasons/season-1");

    const players = await screen.findByRole("region", { name: "Players" });
    expect(within(players).getByText("2-0")).toBeTruthy();
    const week = screen.getByRole("combobox", { name: "Week" });
    const weekTwoShown = () => within(players).queryByText("2-0") !== null;
    const failure = "We could not load standings for this week.";

    await user.selectOptions(week, "round-1");

    await waitFor(() => expect(heldWeekOne).toHaveLength(1));
    expect(within(players).getByText("As of week 1")).toBeTruthy();
    expect(weekTwoShown()).toBe(false);
    expect(within(players).getByRole("status").textContent).toBe("Loading standings for this week…");

    await act(async () => {
      heldWeekOne[0].reject(new Error("standings unavailable"));
    });

    expect(await within(players).findByText(failure)).toBeTruthy();
    expect(weekTwoShown()).toBe(false);
    expect(within(players).queryByRole("table", { name: "Current standings" })).toBeNull();

    // Week 2 again, then Week 1 loads afresh: no old failure while it is out.
    await user.selectOptions(week, "round-2");
    expect(within(players).getByText("2-0")).toBeTruthy();
    await user.selectOptions(week, "round-1");
    await waitFor(() => expect(heldWeekOne).toHaveLength(2));
    expect(weekTwoShown()).toBe(false);
    expect(within(players).queryByText(failure)).toBeNull();

    // Away and back before it lands: only the latest load shows, never the one left behind.
    await user.selectOptions(week, "round-2");
    await user.selectOptions(week, "round-1");
    await waitFor(() => expect(heldWeekOne).toHaveLength(3));
    await act(async () => {
      heldWeekOne[1].resolve(jsonResponse(weekTwoStandingsEnvelope()));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(weekTwoShown()).toBe(false);
    await act(async () => {
      heldWeekOne[2].resolve(jsonResponse(standingsEnvelope()));
    });

    expect(await within(players).findByText("1-0")).toBeTruthy();
    expect(weekTwoShown()).toBe(false);
    expect(within(players).queryByText(failure)).toBeNull();
  });

  it.each(["standings", "pools"] as const)(
    "ranks the standings, the matches and the card pools by the picked week, with its %s answering first (#693)",
    async (first) => {
      // Monday of Week 2; the order today is the reverse of Week 1's.
      vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
      onPhone();
      const planeswalker = { id: "user-1", username: "planeswalker", display_name: "Planeswalker" };
      const member = { id: "user-2", username: "member", display_name: "Member" };
      const draftFan = { id: "user-3", username: "draft-fan", display_name: "Draft Fan" };
      const standingsOf = (rows: Array<[typeof member, string]>) => ({
        standings: rows.map(([who, record], index) => ({
          rank: index + 1,
          member: who,
          match_record: record,
          game_wins: 0,
          total_points: 0,
          power_ranking: "-"
        }))
      });
      const weekOne = {
        // Planeswalker's pool is left out of Week 1's, as a pool the viewer may not read is.
        pools: poolBreakdownEnvelope({ "user-2": 4, "user-3": 5 }),
        standings: standingsOf([[planeswalker, "1-0"], [member, "0-1"], [draftFan, "0-0"]])
      };
      const held: Partial<Record<"pools" | "standings", () => void>> = {};
      const fetchMock = vi.fn((url: string) => {
        const part = url.includes("/standings?week=1") ? "standings" : url.includes("/breakdown?week=1") ? "pools" : null;
        if (part) {
          return new Promise<Response>((resolve) => {
            held[part] = () => resolve(jsonResponse(weekOne[part]));
          });
        }
        if (url.endsWith("/standings")) {
          return Promise.resolve(jsonResponse(standingsOf([[draftFan, "2-0"], [member, "1-1"], [planeswalker, "0-2"]])));
        }
        if (url.includes("/card-pool/breakdown")) {
          return Promise.resolve(jsonResponse(poolBreakdownEnvelope({ "user-1": 3, "user-2": 4, "user-3": 5 })));
        }
        return Promise.resolve().then(() => seasonPageResponse(url));
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();
      const rowsOf = (table: HTMLElement) =>
        within(table)
          .getAllByRole("row")
          .slice(1)
          .map((row) => [
            row.querySelector(".psl-season-rank-cell")?.textContent,
            playerCellName(row.querySelector(".psl-season-player-cell") as HTMLElement)
          ]);
      const matchPlayers = () =>
        [
          ...within(screen.getByRole("region", { name: "Week 1 matches" }))
            .getByRole("article", { name: "Match 1: Planeswalker vs Member" })
            .querySelectorAll(".psl-season-match-player")
        ].map((player) => [
          player.querySelector(".psl-season-match-rank")?.textContent ?? null,
          player.querySelector(".psl-season-player-name")?.textContent,
          player.querySelector(".psl-season-match-record")?.textContent ?? null
        ]);

      renderAt("/seasons/season-1");

      const players = await screen.findByRole("region", { name: "Players" });
      await user.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-1");
      await waitFor(() => expect(Object.keys(held).sort()).toEqual(["pools", "standings"]));

      await act(async () => {
        held[first]?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      // Only Week 1's places, or none while they load: never today's.
      expect(within(players).queryByText("2-0")).toBeNull();
      expect(matchPlayers().flatMap(([badge]) => (badge ? [badge] : []))).not.toContain("#3");

      await act(async () => {
        held[first === "standings" ? "pools" : "standings"]?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(rowsOf(within(players).getByRole("table", { name: "Current standings" }))).toEqual([
        ["1", "Planeswalker"],
        ["2", "Member"],
        ["3", "Draft Fan"]
      ]);
      expect(matchPlayers()).toEqual([
        ["#1", "Planeswalker", "1-0"],
        ["#2", "Member", "0-1"]
      ]);
      await showCardPools();
      // Each pool keeps its player's place that week, also with a pool left out.
      expect(rowsOf(within(players).getByRole("table", { name: "Pool rarity breakdown" }))).toEqual([
        ["2", "Member"],
        ["3", "Draft Fan"]
      ]);
    }
  );

  it.each(["resolves", "rejects"] as const)(
    "keeps current standings when the obsolete week-1 standings request %s after Week 2 is chosen again",
    async (outcome) => {
      // Monday of Week 2: Week 2 shows the current standings.
      vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
      let settleWeekOne: () => void = () => undefined;
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(verifiedUserResponse())
        .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
        .mockResolvedValueOnce(jsonResponse(weekTwoStandingsEnvelope()))
        .mockResolvedValueOnce(jsonResponse(twoWeekScheduleEnvelope()))
        .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
        .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()))
        .mockImplementationOnce(
          () =>
            new Promise<Response>((resolve, reject) => {
              settleWeekOne = () =>
                outcome === "resolves"
                  ? resolve(jsonResponse(standingsEnvelope()))
                  : reject(new Error("standings unavailable"));
            })
        );
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      renderAt("/seasons/season-1");

      const leagueTableRegion = (await screen.findByRole("heading", { name: "Players" })).closest(
        "section"
      ) as HTMLElement;
      const leagueTableWeek = screen.getByRole("combobox", { name: "Week" });

      await userEvent.selectOptions(leagueTableWeek, "round-1");
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/v1/seasons/season-1/standings?week=1",
          expect.objectContaining({ credentials: "include" })
        );
      });
      await userEvent.selectOptions(leagueTableWeek, "round-2");
      await act(async () => {
        settleWeekOne();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(within(leagueTableRegion).getByText("2-0")).toBeTruthy();
      expect(within(leagueTableRegion).queryByText("1-0")).toBeNull();
      expect(within(leagueTableRegion).queryByText("We could not load standings for this week.")).toBeNull();
    }
  );

  it.each(["resolves", "rejects"] as const)(
    "keeps the newer Card Pool week when the obsolete week's pools request %s last",
    async (outcome) => {
      const heldPools: Array<{
        reject: (error: Error) => void;
        resolve: (response: Response) => void;
      }> = [];
      const poolResponse = (quantity: number) =>
        jsonResponse(poolBreakdownEnvelope({ "user-1": quantity, "user-2": quantity }));
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(verifiedUserResponse())
        .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
        .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
        .mockResolvedValueOnce(jsonResponse(twoWeekScheduleEnvelope()))
        .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
        .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()))
        .mockImplementation(
          () =>
            new Promise<Response>((resolve, reject) => {
              heldPools.push({ reject, resolve });
            })
        );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      answerYourWeek();

      renderAt("/seasons/season-1");

      const poolRegion = await showCardPools();
      const poolWeek = screen.getByRole("combobox", { name: "Week" });
      const planeswalkerRow = () => within(poolRegion).getByRole("row", { name: /Planeswalker/ });

      await userEvent.selectOptions(poolWeek, "round-2");
      await waitFor(() => expect(heldPools).toHaveLength(1));
      await userEvent.selectOptions(poolWeek, "round-1");
      await waitFor(() => expect(heldPools).toHaveLength(2));
      const [obsolete, newer] = heldPools;

      await act(async () => {
        newer.resolve(poolResponse(7));
      });
      await waitFor(() => {
        expect(within(planeswalkerRow()).getAllByText("7").length).toBeGreaterThan(0);
      });
      await act(async () => {
        if (outcome === "resolves") {
          obsolete.resolve(poolResponse(5));
        } else {
          obsolete.reject(new Error("pool unavailable"));
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(within(planeswalkerRow()).getAllByText("7").length).toBeGreaterThan(0);
      expect(within(planeswalkerRow()).queryByText("5")).toBeNull();
      expect(within(poolRegion).queryByText("We could not load pool breakdown.")).toBeNull();
    }
  );

  it("starts the next season's tables on its current week after a season switch", async () => {
    // Monday of Week 2 (#514).
    vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
    let goTo: (path: string) => void = () => undefined;
    function NavigationHandle() {
      const navigate = useNavigate();
      goTo = (path) => void navigate(path);
      return null;
    }
    const seasonTwo = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
    // Season 2 shares the `round-N` week ids but has different week-2 players.
    const seasonTwoSchedule = twoWeekScheduleEnvelope() as {
      schedule: { matches: Array<Record<string, unknown>> };
    };
    seasonTwoSchedule.schedule.matches[1] = {
      ...seasonTwoSchedule.schedule.matches[1],
      player_one: { id: "user-3", username: "draft-fan", display_name: "Draft Fan" },
      player_two: { id: "user-4", username: "control-mage", display_name: "Control Mage" }
    };
    const responseFor = (url: string): unknown => {
      const isSeasonTwo = url.includes("/seasons/season-2");
      if (url.includes("/card-pool/breakdown")) {
        const quantity = isSeasonTwo ? 7 : 3;
        return poolBreakdownEnvelope({ "user-1": quantity, "user-2": quantity, "user-3": quantity, "user-4": quantity });
      }
      if (url.includes("/standings?week=")) {
        return standingsEnvelope();
      }
      if (url.includes("/standings")) {
        return weekTwoStandingsEnvelope();
      }
      if (url.includes("/schedule")) {
        return isSeasonTwo ? seasonTwoSchedule : twoWeekScheduleEnvelope();
      }
      if (url.includes("/playoffs")) {
        return playoffBracketEnvelope("published");
      }
      if (url.endsWith("/seasons/season-2")) {
        return { ...seasonTwo, season: { ...seasonTwo.season, id: "season-2" } };
      }
      if (url.endsWith("/seasons/season-1")) {
        return seasonEnvelope("member", "scheduled");
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) => Promise.resolve().then(() => jsonResponse(responseFor(url))));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-1"]}>
        <NavigationHandle />
        <AppRoutes />
      </MemoryDataRouter>
    );
    let players = await screen.findByRole("region", { name: "Players" });
    // Season 1 opens on Week 2; the player moves the page to Week 1.
    expect(seasonWeekValue()).toBe("round-2");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-1");
    await waitFor(() => {
      expect(within(screen.getByRole("table", { name: "Current standings" })).getByText("1-0")).toBeTruthy();
    });
    expect(seasonWeekValue()).toBe("round-1");

    act(() => goTo("/seasons/season-2"));

    await waitFor(() => {
      expect(seasonWeekValue()).toBe("round-2");
    });
    expect(
      fetchMock.mock.calls.map(([url]) => url as string).filter((url) => url.includes("/seasons/season-2/card-pool/breakdown"))
    ).toEqual(["/api/v1/seasons/season-2/card-pool/breakdown?week=2"]);
    const matchRegion = screen.getByRole("region", { name: "Week 2 matches" });
    players = screen.getByRole("region", { name: "Players" });
    expect(within(players).getByText("2-0")).toBeTruthy();
    expect(within(players).queryByText("1-0")).toBeNull();
    const weekTwoBoard = within(matchRegion).getByLabelText("Week 2 pairings");
    expect(within(weekTwoBoard).getAllByText("Draft Fan").length).toBeGreaterThan(0);
    players = await showCardPools();
    expect(
      within(within(players).getByRole("row", { name: /Planeswalker/ })).getAllByText("7").length
    ).toBeGreaterThan(0);
    expect(within(players).queryByText("Draft Fan")).toBeNull();
    expect(
      fetchMock.mock.calls.some(([url]) => (url as string).includes("/seasons/season-2/standings?week="))
    ).toBe(false);
  });

  it("works the next season's current week out from today's date, not the date the page opened on", async () => {
    // Friday night of Week 1, an hour before New York midnight.
    vi.setSystemTime(new Date("2026-06-13T03:00:00Z"));
    let goTo: (path: string) => void = () => undefined;
    function NavigationHandle() {
      const navigate = useNavigate();
      goTo = (path) => void navigate(path);
      return null;
    }
    const seasonTwo = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
    const fetchMock = vi.fn((url: string) =>
      Promise.resolve().then(() =>
        url.endsWith("/seasons/season-2")
          ? jsonResponse({ season: { ...seasonTwo.season, id: "season-2" } })
          : seasonPageResponse(url)
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-1"]}>
        <NavigationHandle />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await showCardPools();
    expect(seasonWeekValue()).toBe("round-1");

    // Week 2 starts while the page stays open, and the player goes straight to another season: no focus.
    vi.setSystemTime(new Date("2026-06-13T05:00:00Z"));
    act(() => goTo("/seasons/season-2"));

    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([url]) => url.includes("/seasons/season-2/card-pool/breakdown"))).toBe(true);
    });
    await waitFor(() => {
      expect(seasonWeekValue()).toBe("round-2");
    });
    const seasonTwoRequests = (part: string) =>
      fetchMock.mock.calls.map(([url]) => url).filter((url) => url.includes(`/seasons/season-2/${part}`));
    expect(seasonTwoRequests("card-pool/breakdown")).toEqual(["/api/v1/seasons/season-2/card-pool/breakdown?week=2"]);
    expect(seasonTwoRequests("standings?week=")).toEqual([]);
  });

  it("keeps a newer focus refresh's standings and schedule when an older one answers last", async () => {
    const older = { schedule: twoWeekScheduleEnvelope(), standings: standingsEnvelope() };
    const newer = { schedule: threeWeekScheduleEnvelope(), standings: weekTwoStandingsEnvelope() };
    const loads = { schedule: 0, standings: 0 };
    const releaseOlderRefresh: Array<() => void> = [];
    const fetchMock = vi.fn((url: string) => {
      const part = url.endsWith("/standings") ? "standings" : url.includes("/schedule") ? "schedule" : null;
      if (part === null) {
        return Promise.resolve().then(() => seasonPageResponse(url));
      }
      loads[part] += 1;
      // Load 1 opens the page, load 2 is the older refresh and load 3 the newer one.
      const body = loads[part] === 3 ? newer[part] : older[part];
      if (loads[part] !== 2) {
        return Promise.resolve(jsonResponse(body));
      }
      return new Promise<Response>((resolve) => {
        releaseOlderRefresh.push(() => resolve(jsonResponse(body)));
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const leagueTableWeeks = () =>
      within(screen.getByRole("combobox", { name: "Week" })).getAllByRole("option");

    renderAt("/seasons/season-1");

    const leagueTableRegion = (await screen.findByRole("heading", { name: "Players" })).closest(
      "section"
    ) as HTMLElement;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(releaseOlderRefresh).toHaveLength(2));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(await within(leagueTableRegion).findByText("2-0")).toBeTruthy();
    expect(leagueTableWeeks()).toHaveLength(3);

    await act(async () => {
      for (const release of releaseOlderRefresh) {
        release();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(leagueTableRegion).getByText("2-0")).toBeTruthy();
    expect(within(leagueTableRegion).queryByText("1-0")).toBeNull();
    expect(leagueTableWeeks()).toHaveLength(3);
  });

  // The current week is the latest week whose start date is on or before today in New York, else Week 1
  // (#514): the profile's and the commissioner dashboard's rule. Week 2 starts on Saturday 2026-06-13.
  it.each([
    { now: "2026-06-05T16:00:00Z", offsetSeconds: 0, week: 1, when: "before Week 1 starts" },
    { now: "2026-06-13T03:59:00Z", offsetSeconds: 0, week: 1, when: "on the last day of Week 1" },
    { now: "2026-06-13T04:00:00Z", offsetSeconds: 0, week: 2, when: "from New York midnight on Week 2's start date" },
    { now: "2026-12-07T16:00:00Z", offsetSeconds: 0, week: 2, when: "after the last week" },
    // The sandbox clock runs an hour ahead, so New York midnight has already passed.
    { now: "2026-06-13T03:00:00Z", offsetSeconds: 3600, week: 2, when: "on the sandbox clock's date" }
  ])("opens every season table on Week $week $when", async ({ now, offsetSeconds, week }) => {
    vi.setSystemTime(new Date(now));
    window.localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(offsetSeconds));
    const fetchMock = vi.fn((url: string) => Promise.resolve().then(() => seasonPageResponse(url)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    await showCardPools();
    expect(seasonWeekValue()).toBe(`round-${week}`);
    expect(fetchMock.mock.calls.map(([url]) => url).filter((url) => url.includes("/card-pool/breakdown"))).toEqual([
      `/api/v1/seasons/season-1/card-pool/breakdown?week=${week}`
    ]);
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/standings?week="))).toBe(false);
  });

  it("never counts a week without a start date as started", async () => {
    vi.setSystemTime(new Date("2026-12-07T16:00:00Z"));
    const envelope = twoWeekScheduleEnvelope() as {
      schedule: Record<string, unknown> & {
        matches: Array<Record<string, unknown>>;
        rounds: Array<Record<string, unknown>>;
      };
    };
    const undated = (item: Record<string, unknown>) =>
      item.round_number === 2 ? { ...item, round_start_date: null } : item;
    const schedule = {
      schedule: {
        ...envelope.schedule,
        rounds: envelope.schedule.rounds.map(undated),
        matches: envelope.schedule.matches.map(undated)
      }
    };
    globalThis.fetch = vi.fn((url: string) =>
      Promise.resolve().then(() => seasonPageResponse(url, schedule))
    ) as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    await showCardPools();
    expect(seasonWeekValue()).toBe("round-1");
  });

  it("keeps Table 1 when the backend does not select a main table", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(noMainTableScheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const matchTableRegion = await screen.findByRole("region", { name: /^Week \d+ matches$/ });
    const firstMatch = within(matchTableRegion).getByRole("article", {
      name: "Match 1: Planeswalker vs Member"
    });

    expect(within(firstMatch).getByText("Table 1")).toBeTruthy();
    expect(within(firstMatch).queryByText("Main Table")).toBeNull();
  });

  it("puts the backend-selected main table match first on the season page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(backendSelectedMainTableScheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(
        jsonResponse(poolBreakdownEnvelope({ "user-1": 3, "user-2": 4, "user-3": 2, "user-4": 2 }))
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const matchTableRegion = await screen.findByRole("region", { name: /^Week \d+ matches$/ });
    const matches = within(matchTableRegion).getAllByRole("article");
    const selectedMatch = within(matchTableRegion).getByRole("article", {
      name: "Match 1: Draft Fan vs Control Mage"
    });
    const otherMatch = within(matchTableRegion).getByRole("article", {
      name: "Match 2: Planeswalker vs Member"
    });

    expect(matches[0]).toBe(selectedMatch);
    expect(within(selectedMatch).getByText("Main Table")).toBeTruthy();
    expect(within(selectedMatch).queryByText("Table 1")).toBeNull();
    expect(within(otherMatch).queryByText("Main Table")).toBeNull();
    expect(within(otherMatch).getByText("Table 2")).toBeTruthy();
  });

  it("keeps weekly add out of the Card Pool panel", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const cardPoolRegion = await showCardPools();
    expect(within(cardPoolRegion).queryByRole("button", { name: "Weekly Add" })).toBeNull();
  });

  it.each([
    { inCatchUp: true, finishedAt: null },
    { inCatchUp: false, finishedAt: "2026-12-02T15:00:00Z" }
  ])("shows the catch-up banner only while the season is in catch-up ($inCatchUp)", async ({ inCatchUp, finishedAt }) => {
    const season = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
    Object.assign(season.season, { catch_up: true, catch_up_finished_at: finishedAt, in_catch_up: inCatchUp });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(season))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    await showCardPools();
    expect(
      screen.queryByText(
        "This season is in catch-up. Enter past weeks, results and Weekly Adds, then finish catch-up."
      ) !== null
    ).toBe(inCatchUp);
  });

  it("redirects the legacy season playoff route to the season page", async () => {
    const paths: string[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", "2026-06-07T20:00:00Z", "completed")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerYourWeek();

    renderAt("/seasons/season-1/playoff", (path) => paths.push(path));

    const players = await screen.findByRole("region", { name: "Players" });
    const band = screen.getByRole("region", { name: "Friday Sealed" });
    expect(within(band).getByText("Jun 6 – Jun 12")).toBeTruthy();
    expect(within(band).getByRole("combobox", { name: "Week" })).toBeTruthy();
    expect(within(band).getByRole("button", { name: "Season rules" })).toBeTruthy();
    expect(screen.queryByText("Table leader")).toBeNull();
    expect(screen.queryByText("Season command table")).toBeNull();
    expect(screen.queryByText("Regular-season standings and match record tiebreakers.")).toBeNull();
    expect(screen.getByRole("button", { name: /^My season pool/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^My season decks/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Season Vault / Decks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Ask the Commissioner" })).toBeNull();
    const matchTableRegion = screen.getByRole("region", { name: "Week 1 matches" });
    expect(within(matchTableRegion).queryByText("Schedule board")).toBeNull();
    expect(within(matchTableRegion).queryByText("Selected week")).toBeNull();
    expect(within(matchTableRegion).getByText("Jun 6 – Jun 12 · 1 of 1 played")).toBeTruthy();
    expect(within(matchTableRegion).getByText("Main Table")).toBeTruthy();
    expect(within(matchTableRegion).queryByText("Table 1")).toBeNull();
    expect(within(matchTableRegion).getByRole("link", { name: "Match details for Planeswalker vs Member" })).toBeTruthy();
    // The same text the schedule rows and the match page show for this match's agreed time.
    expect(within(matchTableRegion).getByText("Sun, Jun 7 · 4:00 PM EDT")).toBeTruthy();
    expect(within(matchTableRegion).queryByText("(EST)")).toBeNull();
    // The winner's games first (#676), with a hyphen as the Season mockup draws scores (AID-692).
    expect(within(matchTableRegion).getByText("Planeswalker won 2-1")).toBeTruthy();
    expect(within(matchTableRegion).queryByText("Match record 1-0")).toBeNull();
    const standingsTable = within(players).getByRole("table", { name: "Current standings" });
    expect(within(standingsTable).getByText("Games won")).toBeTruthy();
    expect(within(standingsTable).queryByText("Game wins")).toBeNull();
    expect(screen.queryByRole("region", { name: "Playoff outlook" })).toBeNull();
    expect(screen.getByLabelText("Match 1: Planeswalker vs Member")).toBeTruthy();
    await showCardPools();
    const poolBreakdown = within(players).getByRole("table", { name: "Pool rarity breakdown" });
    expect(within(poolBreakdown).getByText("Packs")).toBeTruthy();
    expect(within(poolBreakdown).queryByText("Deck bench")).toBeNull();
    expect(await within(poolBreakdown).findByText("Planeswalker")).toBeTruthy();
    expect(await within(poolBreakdown).findByText("Member")).toBeTruthy();
    await waitFor(() => {
      expect(within(poolBreakdown).getAllByText("3").length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("Published bracket")).toBeNull();
    expect(screen.queryByText("Knightmare")).toBeNull();
    expect(screen.queryByText("Grand Champion")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Current season overview" })).toBeNull();
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/seasons/season-1");
    });
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { level: 1 }).textContent).toBe("Season");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/standings",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/schedule?view=published",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/playoffs",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).toHaveBeenCalledWith(POOL_BREAKDOWN_URL, expect.objectContaining({ credentials: "include" }));
  });

  it("shows match times on the season page in the viewer's timezone, not New York's", async () => {
    switchTimeZone("America/Los_Angeles");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(buildScheduleEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const matchTableRegion = await screen.findByRole("region", { name: /^Week \d+ matches$/ });
    expect(await within(matchTableRegion).findByText("Sun, Jun 7 · 1:00 PM PDT")).toBeTruthy();
  });

  it("shows match times on the season page in the profile timezone, not the browser's", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["user"], "America/Los_Angeles"))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(buildScheduleEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    const matchTableRegion = await screen.findByRole("region", { name: /^Week \d+ matches$/ });
    expect(await within(matchTableRegion).findByText("Sun, Jun 7 · 1:00 PM PDT")).toBeTruthy();
  });

  it("opens the season-scoped deck workspace with vault eligibility", async () => {
    const paths: string[] = [];
    const user = userEvent.setup();
    let resolveWeeklySubmission: (response: Response) => void = () => {};
    const weeklySubmissionResponse = new Promise<Response>((resolve) => {
      resolveWeeklySubmission = resolve;
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()))
      // The workspace opens on the Season Pool, which loads before the page's own requests.
      .mockResolvedValueOnce(jsonResponse(cardPoolEnvelope()))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockReturnValueOnce(weeklySubmissionResponse);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const stopAnsweringYourWeek = answerYourWeek();

    renderAt("/seasons/season-1/playoff", (path) => paths.push(path));

    const seasonPoolButton = await screen.findByRole("button", { name: /^My season pool/ });
    // Your week's last request is the member's decks.
    await screen.findByRole("button", { name: /^My season decks \d+ decks?$/ });
    stopAnsweringYourWeek();
    await user.click(seasonPoolButton);

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    await waitFor(() => {
      expect(within(mainNavigation).getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    });
    expect(within(mainNavigation).queryByRole("heading", { name: "Season Pool / Decks" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /Vault \/ Deck Builder/ })).toBeNull();
    expect(
      screen.queryByText("Build season decks from your saved season card pool and export snapshots to your profile decks.")
    ).toBeNull();
    const weeklyAddButton = await screen.findByRole("button", { name: "Weekly Add" });
    expect(weeklyAddButton.tagName).toBe("A");
    expect(weeklyAddButton.getAttribute("aria-disabled")).toBe("true");
    expect(weeklyAddButton.className).toContain("psl-season-vault-weekly-add-button");
    expect(screen.queryByRole("button", { name: "Loading weekly add..." })).toBeNull();
    expect(screen.queryByText("Week 1: 0 of 2 cards remaining." )).toBeNull();
    expect(screen.queryByText("Season cap reached." )).toBeNull();
    resolveWeeklySubmission(jsonResponse(weeklySubmissionEnvelope(false)));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=1",
        expect.objectContaining({ credentials: "include" })
      );
    });
    const backLink = screen.getByRole("link", { name: "Back to season page" });
    expect(backLink.getAttribute("href")).toBe("/seasons/season-1");
    expect(backLink.className).toContain("psl-season-vault-back-link");
    const css = readFileSync("src/styles/app.css", "utf8");
    const controlsRule = css.match(/\.psl-season-vault-back-link,\s*\.psl-season-vault-weekly-add-button \{[^}]+\}/)?.[0] ?? "";
    expect(controlsRule).not.toContain("position: absolute");
    // The strip's buttons take the shared button look, not a fill of their own (#784, D-211).
    expect(controlsRule).not.toContain("background");
    expect(controlsRule).not.toContain("border");
    expect(controlsRule).toContain("transition: none");
    expect(controlsRule).toContain("appearance: none");
    // One strip above the workspace (#674): ‹ Back to season page, then Weekly Add with its note or error beside it.
    const strip = backLink.parentElement as HTMLElement;
    expect(strip.className).toBe("psl-season-vault-strip");
    expect(weeklyAddButton.parentElement?.className).toBe("psl-season-vault-weekly-add");
    expect(weeklyAddButton.parentElement?.parentElement).toBe(strip);
    expect(backLink.compareDocumentPosition(weeklyAddButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const backLinkRule = css.match(/\.psl-season-vault-back-link \{[^}]+\}/)?.[0] ?? "";
    expect(backLinkRule).not.toContain("position:");
    const stripRule = css.match(/\.psl-season-vault-strip \{[^}]+\}/)?.[0] ?? "";
    expect(stripRule).toContain("display: flex");
    expect(stripRule).toContain("flex-wrap: wrap");
    expect(stripRule).toContain("margin-left: calc(50% - 50vw + 1rem)");
    expect(stripRule).toContain("padding-top: 0.75rem");
    const weeklyAddRowRule = css.match(/\.psl-season-vault-weekly-add \{[^}]+\}/)?.[0] ?? "";
    expect(weeklyAddRowRule).not.toContain("position:");
    // The strip takes the height it needs and the workspace the rest, so a wrapped note never overlaps it (#522).
    const seasonVaultContainerRule =
      css.match(/\.psl-main-vault > \.container:has\(> \.psl-season-vault-strip\) \{[^}]+\}/)?.[0] ?? "";
    expect(seasonVaultContainerRule).toContain("grid-template-rows: auto minmax(0, 1fr)");
    const disabledWeeklyAddRule = css.match(/\.psl-season-vault-weekly-add-button\[aria-disabled="true"\] \{[^}]+\}/)?.[0] ?? "";
    expect(disabledWeeklyAddRule).toBe("");
    const seasonVaultPageRule = css.match(/\.psl-season-vault-strip ~ \.psl-vault-page \{[^}]+\}/)?.[0] ?? "";
    expect(seasonVaultPageRule).toContain("padding-top: 0.5rem");
    // Only where the page scrolls does the season workspace keep a fixed height; elsewhere it fills its row.
    const phoneMediaStart = css.indexOf("@media screen and (max-width: 480px), screen and (max-height: 480px) {");
    const seasonVaultWorkspaceRule = /\.psl-season-vault-strip ~ \.psl-vault-page \.psl-vault-deck-workspace \{[^}]+\}/g;
    const workspaceRules = [...css.matchAll(seasonVaultWorkspaceRule)];
    expect(workspaceRules.map((rule) => (rule.index ?? 0) > phoneMediaStart)).toEqual([true]);
    expect(workspaceRules[0]?.[0]).toContain("height: calc(100dvh - 7.3125rem)");
    expect(workspaceRules[0]?.[0]).toContain("min-height: calc(100dvh - 7.3125rem)");
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/seasons/season-1/season-vault-deck-builder?open=pool");
    });
  });

  // Route-based answers for a season page and the season workspace its buttons open (#470).
  function seasonWorkspaceFetch(layout: "upcoming" | "active") {
    return vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me") {
        return menuProfileResponse();
      }
      if (url === "/api/v1/seasons/season-1") {
        return jsonResponse(layout === "upcoming" ? upcomingSeasonEnvelope() : seasonEnvelope("member", "scheduled"));
      }
      if (url.startsWith("/api/v1/seasons/season-1/schedule")) {
        return jsonResponse(layout === "upcoming" ? withWeekOneBye(draftScheduleEnvelope()) : scheduleEnvelope());
      }
      if (url === "/api/v1/seasons/season-1/standings") {
        return jsonResponse(standingsEnvelope());
      }
      if (url === "/api/v1/seasons/season-1/playoffs") {
        return jsonResponse(playoffBracketEnvelope("published"));
      }
      if (url === POOL_BREAKDOWN_URL) {
        return jsonResponse(poolBreakdownEnvelope());
      }
      if (url.startsWith("/api/v1/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(weeklySubmissionEnvelope(false));
      }
      if (url.startsWith("/api/v1/seasons/season-1/card-pools/user-1")) {
        return jsonResponse(cardPoolEnvelope());
      }
      if (url === "/api/v1/seasons/season-1/decks/user-1/deck-1") {
        const [deck] = (seasonDecksEnvelope() as { decks: Record<string, unknown>[] }).decks;
        return jsonResponse({
          deck: {
            ...deck,
            card_count: 0,
            matches: [],
            has_minimum_size_warning: true,
            minimum_size_shortfall: 40,
            has_ownership_warnings: false,
            has_copy_limit_warnings: false,
            version: "season-version",
            groups: []
          }
        });
      }
      if (url.startsWith("/api/v1/seasons/season-1/decks")) {
        return jsonResponse(seasonDecksEnvelope());
      }
      throw new Error(`Unexpected request: ${url}`);
    });
  }

  // A workspace pane is named for the module it shows (#682), so its id finds it whatever it shows.
  async function findWorkspacePane(pane: "left" | "right"): Promise<HTMLElement> {
    return waitFor(() => {
      const element = document.getElementById(pane === "left" ? "vault-workspace-pane" : "deck-builder-workspace-pane");
      expect(element).toBeTruthy();
      return element as HTMLElement;
    });
  }

  async function expectPaneShows(pane: HTMLElement, moduleName: string) {
    await waitFor(() => expect(pane.getAttribute("aria-label")).toBe(moduleName));
  }

  it.each([
    ["upcoming", "My season pool", "pool", "Season pool"],
    ["upcoming", "My season decks", "decks", "Season decks"],
    ["active", "My season pool", "pool", "Season pool"],
    ["active", "My season decks", "decks", "Season decks"]
  ] as const)("opens the %s season page's %s button as the workspace's ?open=%s, showing %s", async (
    layout,
    button,
    open,
    moduleRegion
  ) => {
    const paths: string[] = [];
    const user = userEvent.setup();
    globalThis.fetch = seasonWorkspaceFetch(layout) as unknown as typeof fetch;

    renderAt("/seasons/season-1", (path) => paths.push(path));
    await user.click(await screen.findByRole("button", { name: new RegExp(`^${button}`) }));

    await waitFor(() => {
      expect(paths.at(-1)).toBe(`/seasons/season-1/season-vault-deck-builder?open=${open}`);
    });
    await expectPaneShows(await findWorkspacePane("left"), moduleRegion);
  });

  it("opens the season workspace on its Season Pool and Season Decks cards without ?open", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/seasons/season-1") {
        // The season's name stays unknown, so the top bar keeps the workspace's own title.
        return new Promise<Response>(() => undefined);
      }
      if (url.startsWith("/api/v1/seasons/season-1/card-pool/weekly-submission")) {
        return jsonResponse(weeklySubmissionEnvelope(false));
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as unknown as typeof fetch;

    renderAt("/seasons/season-1/season-vault-deck-builder");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    expect(await within(mainNavigation).findByRole("heading", { name: "Season Pool / Decks" })).toBeTruthy();
    const poolCard = await screen.findByRole("button", { name: "Open left Season pool" });
    const decksCard = screen.getByRole("button", { name: "Open left Season decks" });
    expect(poolCard.textContent).toBe("Season pool");
    expect(decksCard.textContent).toBe("Season decks");
    expect(screen.queryByRole("region", { name: "Season pool" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Season decks" })).toBeNull();
  });

  it("opens the module a link asks for while the workspace stays open", async () => {
    globalThis.fetch = seasonWorkspaceFetch("active") as unknown as typeof fetch;

    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder?open=pool");
    const leftPane = await findWorkspacePane("left");
    await expectPaneShows(leftPane, "Season pool");
    goTo("/seasons/season-1/season-vault-deck-builder?open=decks");

    // The free right pane takes the decks; the pool stays open on the left.
    await expectPaneShows(await findWorkspacePane("right"), "Season decks");
    expect(leftPane.getAttribute("aria-label")).toBe("Season pool");
  });

  // Opens the user menu and waits for its season entries, which follow the menu's own profile load here.
  async function openSeasonMenu(user: ReturnType<typeof userEvent.setup>): Promise<string[]> {
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await screen.findByRole("menuitem", { name: "Logout" });
    const labels = screen.getAllByRole("menuitem").map((item) => item.textContent ?? "");
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    return labels;
  }

  it("shows no Season Pool or Season Decks in the user menu with the workspace open", async () => {
    const user = userEvent.setup();
    globalThis.fetch = seasonWorkspaceFetch("active") as unknown as typeof fetch;

    renderAt("/seasons/season-1/season-vault-deck-builder");
    await screen.findByRole("button", { name: "Open left Season pool" });
    // None of the top bar's links either (#690).
    expect(await openSeasonMenu(user)).toEqual(["Notifications", "Settings", "Logout"]);

    // A module open in a pane changes nothing in the menu.
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));
    await screen.findByRole("region", { name: "Season pool" });
    expect(await openSeasonMenu(user)).toEqual(["Notifications", "Settings", "Logout"]);
  });

  // The pane tabs replace the pane's home button (#674), so a player can no longer close a module by hand: a link
  // to the pool reopens it in the pane the player switched to the decks.
  it("reopens the Season Pool for a link after the player switched its pane to the decks, keeping the open deck", async () => {
    const user = userEvent.setup();
    globalThis.fetch = seasonWorkspaceFetch("active") as unknown as typeof fetch;

    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder?open=pool");
    const leftPane = await findWorkspacePane("left");
    await expectPaneShows(leftPane, "Season pool");
    // The player switches the pool's pane to the decks by its tab and opens one; the address still says ?open=pool.
    await user.click(within(leftPane).getByRole("tab", { name: "Season decks" }));
    await user.click(await within(leftPane).findByRole("button", { name: /^Week One Tempo.*cards/ }));
    expect(await within(leftPane).findByRole("region", { name: "Week One Tempo" })).toBeTruthy();

    goTo("/seasons/season-1/season-vault-deck-builder?open=pool");

    await expectPaneShows(await findWorkspacePane("right"), "Season pool");
    expect(within(leftPane).getByRole("region", { name: "Week One Tempo" })).toBeTruthy();
  });

  it("reopens Season Decks for a link after the player switched that pane away, keeping the other pane", async () => {
    const user = userEvent.setup();
    globalThis.fetch = seasonWorkspaceFetch("active") as unknown as typeof fetch;

    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder?open=decks");
    const leftPane = await findWorkspacePane("left");
    await expectPaneShows(leftPane, "Season decks");
    // The player switches the left pane to the pool by its tab and shows it as a table.
    await user.click(within(leftPane).getByRole("tab", { name: "Season pool" }));
    await expectPaneShows(leftPane, "Season pool");
    await user.click(within(leftPane).getByRole("button", { name: "Table view" }));

    goTo("/seasons/season-1/season-vault-deck-builder?open=decks");

    await expectPaneShows(await findWorkspacePane("right"), "Season decks");
    // The workspace stayed mounted: a fresh one would show the pool as a grid again.
    expect(leftPane.getAttribute("aria-label")).toBe("Season pool");
    expect(within(leftPane).getByRole("button", { name: "Table view" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("opens a link's module in the free pane so a deck open in the other pane stays open", async () => {
    const user = userEvent.setup();
    globalThis.fetch = seasonWorkspaceFetch("active") as unknown as typeof fetch;

    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder?open=pool");
    const leftPane = await findWorkspacePane("left");
    await expectPaneShows(leftPane, "Season pool");
    // The player switches the left pane to the decks and opens one there.
    await user.click(within(leftPane).getByRole("tab", { name: "Season decks" }));
    await user.click(await within(leftPane).findByRole("button", { name: /^Week One Tempo.*cards/ }));
    expect(await within(leftPane).findByRole("region", { name: "Week One Tempo" })).toBeTruthy();

    goTo("/seasons/season-1/season-vault-deck-builder?open=pool");

    await expectPaneShows(await findWorkspacePane("right"), "Season pool");
    expect(within(leftPane).getByRole("region", { name: "Week One Tempo" })).toBeTruthy();
  });

  it("expands a collapsed free pane when a link opens a module in it", async () => {
    const user = userEvent.setup();
    globalThis.fetch = seasonWorkspaceFetch("active") as unknown as typeof fetch;

    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder?open=decks");
    const leftPane = await findWorkspacePane("left");
    await user.click(await within(leftPane).findByRole("button", { name: /^Week One Tempo.*cards/ }));
    await within(leftPane).findByRole("region", { name: "Week One Tempo" });
    const rightPane = await findWorkspacePane("right");
    await user.click(within(rightPane).getByRole("button", { name: "Collapse right pane" }));
    expect(rightPane.classList.contains("psl-vault-pane-collapsed")).toBe(true);

    goTo("/seasons/season-1/season-vault-deck-builder?open=pool");

    await expectPaneShows(rightPane, "Season pool");
    expect(rightPane.classList.contains("psl-vault-pane-collapsed")).toBe(false);
    expect(
      within(rightPane).getByRole("button", { name: "Collapse right pane" }).getAttribute("aria-expanded")
    ).toBe("true");
    expect(within(leftPane).getByRole("region", { name: "Week One Tempo" })).toBeTruthy();
  });

  it("expands a collapsed pane when a link asks for the module already open in it", async () => {
    const user = userEvent.setup();
    globalThis.fetch = seasonWorkspaceFetch("active") as unknown as typeof fetch;
    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder?open=pool");
    const leftPane = await findWorkspacePane("left");
    await expectPaneShows(leftPane, "Season pool");
    await user.click(screen.getByRole("button", { name: "Open right Season decks" }));
    await screen.findByRole("region", { name: "Season decks" });
    await user.click(within(leftPane).getByRole("button", { name: "Collapse left pane" }));
    expect(leftPane.classList.contains("psl-vault-pane-collapsed")).toBe(true);

    goTo("/seasons/season-1/season-vault-deck-builder?open=pool");

    await waitFor(() => expect(leftPane.classList.contains("psl-vault-pane-collapsed")).toBe(false));
    expect(leftPane.getAttribute("aria-label")).toBe("Season pool");
    expect(screen.getByRole("region", { name: "Season decks" })).toBeTruthy();
  });

  it("drops one season's pool and decks when a link opens another season's workspace", async () => {
    let answerSeasonOneDecks: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") {
        return verifiedUserResponse();
      }
      // The player's current season is season-2, the one the link opens.
      if (url === "/api/v1/profile/me") {
        return menuProfileResponse("season-2");
      }
      if (url === "/api/v1/seasons/season-1") {
        return jsonResponse(seasonEnvelope("member", "scheduled"));
      }
      if (url === "/api/v1/seasons/season-2") {
        return jsonResponse(forSeasonTwo(seasonEnvelope("member", "scheduled"), "Friday Sealed", "Saturday Sealed"));
      }
      if (url.includes("/card-pool/weekly-submission")) {
        return jsonResponse(weeklySubmissionEnvelope(false));
      }
      if (url.startsWith("/api/v1/seasons/season-1/card-pools/user-1")) {
        return jsonResponse(cardPoolEnvelope());
      }
      if (url.startsWith("/api/v1/seasons/season-2/card-pools/user-1")) {
        return jsonResponse(forSeasonTwo(cardPoolEnvelope(), "Helpful Hunter", "Grizzly Bears"));
      }
      // Season-1's deck list answers only after the player has moved on to season-2.
      if (url.startsWith("/api/v1/seasons/season-1/decks")) {
        return new Promise<Response>((resolve) => {
          answerSeasonOneDecks = resolve;
        });
      }
      if (url.startsWith("/api/v1/seasons/season-2/decks")) {
        return jsonResponse(forSeasonTwo(seasonDecksEnvelope(), "Week One Tempo", "Season Two Midrange"));
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const requested = (prefix: string) => fetchMock.mock.calls.some(([url]) => String(url).startsWith(prefix));

    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder?open=decks");
    await waitFor(() => expect(requested("/api/v1/seasons/season-1/decks")).toBe(true));
    goTo("/seasons/season-2/season-vault-deck-builder?open=decks");

    const leftPane = await findWorkspacePane("left");
    expect(await within(leftPane).findByRole("button", { name: /^Season Two Midrange.*cards/ })).toBeTruthy();
    expect(requested("/api/v1/seasons/season-2/decks")).toBe(true);
    expect(requested("/api/v1/seasons/season-2/card-pools/user-1")).toBe(true);
    await act(async () => {
      answerSeasonOneDecks(jsonResponse(seasonDecksEnvelope()));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByText("Week One Tempo")).toBeNull();
    expect(within(leftPane).getByRole("button", { name: /^Season Two Midrange.*cards/ })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Open right Season pool" }));
    const poolPanel = await screen.findByRole("region", { name: "Season pool" });
    expect(await within(poolPanel).findByRole("article", { name: "Grizzly Bears" })).toBeTruthy();
    expect(within(poolPanel).queryByRole("article", { name: "Helpful Hunter" })).toBeNull();
  });

  it("drops one season's title and the card details open in its Weekly Add when a link opens another season's workspace (#881)", async () => {
    let answerSeasonTwo: () => void = () => undefined;
    const seasonTwoHeld = new Promise<void>((resolve) => {
      answerSeasonTwo = resolve;
    });
    const [poolItem] = (cardPoolEnvelope() as { pool: { items: Array<{ card: Record<string, unknown> }> } }).pool.items;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me") {
        return menuProfileResponse();
      }
      if (url === "/api/v1/seasons/season-1") {
        return jsonResponse(seasonEnvelope("member", "scheduled"));
      }
      if (url === "/api/v1/seasons/season-2") {
        await seasonTwoHeld;
        return jsonResponse(forSeasonTwo(seasonEnvelope("member", "scheduled"), "Friday Sealed", "Saturday Sealed"));
      }
      if (url.includes("/card-pool/weekly-submission")) {
        return jsonResponse(weeklyAddStatusEnvelope());
      }
      if (url.includes("/cards/search")) {
        return jsonResponse({
          items: [{ ...poolItem.card, finishes: ["nonfoil", "foil"] }],
          pagination: { limit: 100, offset: 0, has_more: false, total_count: 1 }
        });
      }
      if (url.includes("/card-pools/user-1")) {
        return jsonResponse(cardPoolEnvelope());
      }
      if (url.includes("/decks")) {
        return jsonResponse(seasonDecksEnvelope());
      }
      throw new Error(`Unexpected request: ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    const navbarTitle = () =>
      within(screen.getByRole("navigation", { name: "main navigation" })).getByRole("heading", { level: 1 }).textContent;
    const cardDetails = () => screen.queryByRole("dialog", { name: /Helpful Hunter/ });

    const goTo = renderWithNavigation("/seasons/season-1/season-vault-deck-builder");
    await waitFor(() => expect(navbarTitle()).toBe("Friday Sealed"));
    // The browser blocks the window, so the Weekly Add opens here; a card's details open without picking it.
    await user.click(await screen.findByRole("button", { name: "Weekly Add" }));
    const weeklyAdd = await screen.findByRole("dialog", { name: "Weekly Add" });
    await user.click(await within(weeklyAdd).findByRole("button", { name: "View details for Helpful Hunter" }));
    expect(await screen.findByRole("dialog", { name: /Helpful Hunter/ })).toBeTruthy();

    goTo("/seasons/season-2/season-vault-deck-builder");

    expect(navbarTitle()).not.toBe("Friday Sealed");
    expect(cardDetails()).toBeNull();
    await act(async () => {
      answerSeasonTwo();
      await seasonTwoHeld;
    });
    await waitFor(() => expect(navbarTitle()).toBe("Saturday Sealed"));
    expect(cardDetails()).toBeNull();
  });

  it("starts another season's page afresh: its loading state, then what its own address asks for (#881)", async () => {
    let answerSeasonTwo: () => void = () => undefined;
    const seasonTwoHeld = new Promise<void>((resolve) => {
      answerSeasonTwo = resolve;
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes("/seasons/season-2")) {
        return seasonPageResponse(url);
      }
      await seasonTwoHeld;
      const seasonOneAnswer = seasonPageResponse(url.replace("/seasons/season-2", "/seasons/season-1"));
      return jsonResponse(forSeasonTwo(await seasonOneAnswer.json(), "Friday Sealed", "Saturday Sealed"));
    }) as unknown as typeof fetch;
    const goTo = renderWithNavigation("/seasons/season-1");
    expect(await screen.findByRole("button", { name: "Season rules" })).toBeTruthy();

    // A season_rules_updated notification for the other season.
    goTo("/seasons/season-2?rules=open");

    expect(await screen.findByText("Loading the season…")).toBeTruthy();
    expect(screen.queryByText("Friday Sealed")).toBeNull();
    await act(async () => {
      answerSeasonTwo();
      await seasonTwoHeld;
    });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Season rules" })).toBeTruthy();
    expect(screen.queryByText("Friday Sealed")).toBeNull();
  });

  it("renders the dedicated playoff review route for commissioners with approval copy", async () => {
    playoffPageFetch({ brackets: { "bracket-1": playoffBracketEnvelope("draft") } });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    expect(await screen.findByRole("button", { name: "Approve playoffs & complete the regular season" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Seed order" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Regular season" })).toBeNull();
  });

  it("confirms playoff approval, redirects to the published playoff route, and explains reopen limits", async () => {
    const paths: string[] = [];
    const user = userEvent.setup();
    const fetchMock = playoffPageFetch({
      actions: [jsonResponse(playoffBracketEnvelope("published"))],
      brackets: { "bracket-1": playoffBracketEnvelope("draft") }
    });

    renderAt("/seasons/season-1/playoffs/bracket-1", (path) => paths.push(path));

    await user.click(await screen.findByRole("button", { name: "Approve playoffs & complete the regular season" }));

    expect(screen.getByRole("dialog", { name: "Approve Playoffs & Complete Regular Season" })).toBeTruthy();
    expect(screen.getByText(/publishes the playoff bracket/i)).toBeTruthy();
    expect(screen.getByText(/freezes the regular-season snapshot/i)).toBeTruthy();
    expect(screen.getByText(/reopen playoff approval only before playoff results or submissions/i)).toBeTruthy();
    // The shared confirm step's layout: Cancel, then the action (#361).
    expect(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" })).toBeTruthy();

    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Approve Playoffs & Complete Regular Season"
      })
    );

    expect(await screen.findByText("Playoffs approved and the regular season is complete.")).toBeTruthy();
    await waitFor(() => expect(paths.at(-1)).toBe("/seasons/season-1/playoffs/bracket-1"));
    expect(playoffActions(fetchMock)).toEqual([
      ["POST /api/v1/seasons/season-1/playoffs/publish", { keep_seed_order: false }]
    ]);
  });

  it("asks before saving a changed seed order, and warns before leaving it unsaved (#361)", async () => {
    const user = userEvent.setup();
    const fetchMock = playoffPageFetch({
      actions: [jsonResponse(playoffBracketEnvelope("draft"))],
      brackets: { "bracket-1": playoffBracketEnvelope("draft") }
    });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    await user.selectOptions(await screen.findByLabelText("Seed 1 player"), "user-2");
    await user.selectOptions(screen.getByLabelText("Seed 2 player"), "user-1");
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to the seed order. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));

    await user.click(screen.getByRole("button", { name: "Save seed order" }));
    const saveDialog = await findStepDialog("Save seed order");
    expect(within(saveDialog).getByText("Save the draft seed order?")).toBeTruthy();
    await user.click(within(saveDialog).getByRole("button", { name: "Cancel" }));
    expect(playoffActions(fetchMock)).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Save seed order" }));
    await confirmStep(user, "Save seed order");
    expect(await screen.findByText("Draft seed order saved.")).toBeTruthy();
  });

  it("keeps Approve off while the seed order has unsaved changes, and approves once it is saved (#629)", async () => {
    const user = userEvent.setup();
    const draft = playoffBracketEnvelope("draft") as {
      playoff_bracket: { seeds: Array<{ user_id: string }> } & Record<string, unknown>;
    };
    // The server answers the save with seeds 1 and 2 swapped.
    const saved = {
      playoff_bracket: {
        ...draft.playoff_bracket,
        seeds: draft.playoff_bracket.seeds.map((seed) => ({
          ...seed,
          user_id: seed.user_id === "user-1" ? "user-2" : "user-1"
        }))
      }
    };
    const fetchMock = playoffPageFetch({
      actions: [jsonResponse(saved), jsonResponse(playoffBracketEnvelope("published"))],
      brackets: { "bracket-1": draft }
    });
    const approveButton = () =>
      screen.getByRole("button", { name: "Approve playoffs & complete the regular season" }) as HTMLButtonElement;

    renderAt("/seasons/season-1/playoffs/bracket-1");

    await user.selectOptions(await screen.findByLabelText("Seed 1 player"), "user-2");
    await user.selectOptions(screen.getByLabelText("Seed 2 player"), "user-1");

    expect(approveButton().disabled).toBe(true);
    expect(screen.getByText("Save or discard your seed order first.")).toBeTruthy();
    await user.click(approveButton());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(playoffActions(fetchMock)).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Save seed order" }));
    await confirmStep(user, "Save seed order");
    expect(await screen.findByText("Draft seed order saved.")).toBeTruthy();
    expect((screen.getByLabelText("Seed 1 player") as HTMLSelectElement).value).toBe("user-2");
    expect(approveButton().disabled).toBe(false);
    expect(screen.queryByText("Save or discard your seed order first.")).toBeNull();

    await user.click(approveButton());
    await confirmStep(user, "Approve Playoffs & Complete Regular Season");
    expect(await screen.findByText("Playoffs approved and the regular season is complete.")).toBeTruthy();
    expect(playoffActions(fetchMock).map(([address]) => address).at(-1)).toBe(
      "POST /api/v1/seasons/season-1/playoffs/publish"
    );
  });

  it("asks before finalizing the season with a danger button (#361)", async () => {
    const user = userEvent.setup();
    // A published bracket whose placement matches all have winners can be finalized.
    const finalizedEnvelope = playoffBracketEnvelope("finalized") as { playoff_bracket: Record<string, unknown> };
    const readyToFinalize = {
      ...finalizedEnvelope,
      playoff_bracket: { ...finalizedEnvelope.playoff_bracket, champion_user_id: null, status: "published" }
    };
    const fetchMock = playoffPageFetch({ brackets: { "bracket-1": readyToFinalize } });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    const finalize = (await screen.findByRole("button", { name: "Finalize season" })) as HTMLButtonElement;
    await waitFor(() => expect(finalize.disabled).toBe(false));
    await user.click(finalize);
    const dialog = await findStepDialog("Finalize season");
    expect(within(dialog).getByText("Finalize Friday Sealed? This can't be undone in the app.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Finalize season" }).className).toContain("is-danger");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(playoffActions(fetchMock)).toEqual([]);
  });

  it("shows the server's reopen blocker when playoff activity already started", async () => {
    // The real refusal (#563): a 422 envelope whose message says why; the screen keeps no copy.
    const message =
      "Playoff approval can't be reopened once a playoff result or submission is recorded.";
    const user = userEvent.setup();
    playoffPageFetch({
      actions: [jsonResponse({ error: { code: "playoff_result_activity_started", message } }, { status: 422 })],
      brackets: { "bracket-1": playoffBracketEnvelope("published") }
    });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    await user.click(await screen.findByRole("button", { name: "Reopen playoff approval" }));
    await confirmStep(user, "Reopen playoff approval");

    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText("playoff_result_activity_started")).toBeNull();
  });

  it("explains that out-of-date seeds block playoff approval", async () => {
    const user = userEvent.setup();
    playoffPageFetch({
      actions: [
        jsonResponse(
          {
            error: {
              code: "playoff_seeds_out_of_date",
              message:
                "The players in this draft bracket no longer match the regular-season standings. Generate the bracket again, then approve playoffs."
            }
          },
          { status: 422 }
        )
      ],
      brackets: { "bracket-1": playoffBracketEnvelope("draft") }
    });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    await user.click(await screen.findByRole("button", { name: "Approve playoffs & complete the regular season" }));
    await user.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Approve Playoffs & Complete Regular Season"
      })
    );

    expect(
      await screen.findByText(/no longer match the regular-season standings\. Generate the bracket again/i)
    ).toBeTruthy();
    expect(screen.queryByText("playoff_seeds_out_of_date")).toBeNull();
  });

  describe("a draft whose seed order differs from the standings (#594)", () => {
    const seedOrderMessage =
      "The seeds differ from the current standings. Regenerate the bracket, or publish with these seeds.";
    const seedOrderRefusal = () =>
      jsonResponse({ error: { code: "playoff_seed_order_differs", message: seedOrderMessage } }, { status: 422 });

    async function approveIntoSeedOrderChoice(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByRole("button", { name: "Approve playoffs & complete the regular season" }));
      await confirmStep(user, "Approve Playoffs & Complete Regular Season");
      return findStepDialog("Publish with these seeds");
    }

    it("shows the server's message with both choices, and Publish with these seeds keeps the draft's order", async () => {
      const user = userEvent.setup();
      const fetchMock = playoffPageFetch({
        actions: [seedOrderRefusal(), jsonResponse(playoffBracketEnvelope("published"))],
        brackets: { "bracket-1": playoffBracketEnvelope("draft") }
      });

      renderAt("/seasons/season-1/playoffs/bracket-1");

      const choice = await approveIntoSeedOrderChoice(user);
      expect(within(choice).getByText(seedOrderMessage)).toBeTruthy();
      expect(within(choice).getByRole("button", { name: "Regenerate bracket" })).toBeTruthy();
      expect(screen.queryByText("playoff_seed_order_differs")).toBeNull();
      // The first approval asks the server to check the order.
      expect(playoffActions(fetchMock)).toEqual([
        ["POST /api/v1/seasons/season-1/playoffs/publish", { keep_seed_order: false }]
      ]);

      await user.click(within(choice).getByRole("button", { name: "Publish with these seeds" }));

      expect(await screen.findByText("Playoffs approved and the regular season is complete.")).toBeTruthy();
      expect(playoffActions(fetchMock).slice(1)).toEqual([
        ["POST /api/v1/seasons/season-1/playoffs/publish", { keep_seed_order: true }]
      ]);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("starts the regenerate flow from Regenerate bracket", async () => {
      const paths: string[] = [];
      const user = userEvent.setup();
      const draft = playoffBracketEnvelope("draft") as { playoff_bracket: Record<string, unknown> };
      const regenerated = { playoff_bracket: { ...draft.playoff_bracket, id: "bracket-2" } };
      const fetchMock = playoffPageFetch({
        actions: [seedOrderRefusal(), jsonResponse(regenerated, { status: 201 })],
        brackets: { "bracket-1": draft, "bracket-2": regenerated }
      });

      renderAt("/seasons/season-1/playoffs/bracket-1", (path) => paths.push(path));

      const choice = await approveIntoSeedOrderChoice(user);
      await user.click(within(choice).getByRole("button", { name: "Regenerate bracket" }));

      // The same step as the Dashboard's Generate again.
      const regenerate = await findStepDialog("Generate again");
      expect(within(regenerate).getByText(/replaces the draft bracket with new seeds from the current standings/i)).toBeTruthy();
      expect(playoffActions(fetchMock)).toHaveLength(1);
      await user.click(within(regenerate).getByRole("button", { name: "Generate again" }));

      expect(await screen.findByText("Playoff bracket generated.")).toBeTruthy();
      expect(playoffActions(fetchMock).map(([address]) => address).slice(1)).toEqual([
        "POST /api/v1/seasons/season-1/playoffs/generate"
      ]);
      await waitFor(() => expect(paths.at(-1)).toBe("/seasons/season-1/playoffs/bracket-2"));
    });

    it("moves to the regenerated draft without the leave prompt, then warns for new edits", async () => {
      const paths: string[] = [];
      const user = userEvent.setup();
      const draft = playoffBracketEnvelope("draft") as { playoff_bracket: Record<string, unknown> };
      const regenerated = { playoff_bracket: { ...draft.playoff_bracket, id: "bracket-2" } };
      const fetchMock = playoffPageFetch({
        actions: [seedOrderRefusal(), jsonResponse(regenerated, { status: 201 })],
        brackets: { "bracket-1": draft, "bracket-2": regenerated }
      });
      const seedOnePlayer = () => (screen.getByLabelText("Seed 1 player") as HTMLSelectElement).value;

      renderAt("/seasons/season-1/playoffs/bracket-1", (path) => paths.push(path));

      // A saved draft (Approve waits while seed edits are unsaved, #629): approval finds the order differs and the
      // commissioner regenerates.
      const choice = await approveIntoSeedOrderChoice(user);
      await user.click(within(choice).getByRole("button", { name: "Regenerate bracket" }));
      await confirmStep(user, "Generate again");

      // Nothing unsaved to warn about on the move to the new draft.
      expect(await screen.findByText("Playoff bracket generated.")).toBeTruthy();
      await waitFor(() => expect(paths.at(-1)).toBe("/seasons/season-1/playoffs/bracket-2"));
      expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
      expect(seedOnePlayer()).toBe("user-1");
      // The page loaded the new draft it moved to.
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith("/api/v1/seasons/season-1/playoffs/bracket-2", expect.anything())
      );

      // New unsaved edits on the new draft still warn before leaving.
      await user.selectOptions(screen.getByLabelText("Seed 1 player"), "user-2");
      await user.selectOptions(screen.getByLabelText("Seed 2 player"), "user-1");
      await user.click(screen.getByRole("link", { name: "Go to Profile" }));
      expect(within(await findLeaveDialog()).getByText("You have unsaved changes to the seed order. Leave without saving?")).toBeTruthy();
    });

    it("still warns before leaving new seed edits after Generate again fails", async () => {
      const user = userEvent.setup();
      playoffPageFetch({
        actions: [
          seedOrderRefusal(),
          jsonResponse(
            { error: { code: "regular_season_unresolved_matches", message: "Every regular-season match needs a final result." } },
            { status: 422 }
          )
        ],
        brackets: { "bracket-1": playoffBracketEnvelope("draft") }
      });

      renderAt("/seasons/season-1/playoffs/bracket-1");

      const choice = await approveIntoSeedOrderChoice(user);
      await user.click(within(choice).getByRole("button", { name: "Regenerate bracket" }));
      await confirmStep(user, "Generate again");
      const regenerate = await findStepDialog("Generate again");
      expect(await within(regenerate).findByText("Every regular-season match needs a final result.")).toBeTruthy();
      await user.click(within(regenerate).getByRole("button", { name: "Cancel" }));

      await user.selectOptions(screen.getByLabelText("Seed 1 player"), "user-2");
      await user.selectOptions(screen.getByLabelText("Seed 2 player"), "user-1");
      await user.click(screen.getByRole("link", { name: "Go to Profile" }));
      expect(within(await findLeaveDialog()).getByText("You have unsaved changes to the seed order. Leave without saving?")).toBeTruthy();
    });

    it("never lets a generation that finishes after the page was left drop another page's unsaved changes", async () => {
      const paths: string[] = [];
      const user = userEvent.setup();
      let answerGenerate: (response: Response) => void = () => undefined;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/v1/auth/me") {
          return verifiedUserResponse(["playoffs.write"]);
        }
        if (url === "/api/v1/profile/me") {
          return menuProfileResponse();
        }
        if (url === "/api/v1/seasons/season-1") {
          return jsonResponse(seasonEnvelope("commissioner", "active"));
        }
        if (url.startsWith("/api/v1/seasons/season-1/participants")) {
          return jsonResponse(participantsResponse(true));
        }
        if (url === "/api/v1/seasons/season-1/playoffs/bracket-1") {
          return jsonResponse(playoffBracketEnvelope("draft"));
        }
        if (url === "/api/v1/seasons/season-1/standings") {
          return jsonResponse(standingsEnvelope());
        }
        if (url === "/api/v1/seasons/season-1/playoffs/publish" && method === "POST") {
          return seedOrderRefusal();
        }
        if (url === "/api/v1/seasons/season-1/playoffs/generate" && method === "POST") {
          // Held until the commissioner has left the playoff page.
          return new Promise<Response>((resolve) => {
            answerGenerate = resolve;
          });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      // The browser's Back button, which the confirm step's backdrop doesn't stop: a POP in the router's history.
      function BrowserBack() {
        const navigate = useNavigate();
        return (
          <>
            <button onClick={() => void navigate(-1)} type="button">
              Browser Back
            </button>
            <button onClick={() => void navigate("/home")} type="button">
              Leave Profile
            </button>
          </>
        );
      }
      render(
        <MemoryDataRouter initialEntries={["/profile", "/seasons/season-1/playoffs/bracket-1"]}>
          <PathRecorder onPathChange={(path) => paths.push(path)} />
          <BrowserBack />
          <AppRoutes />
        </MemoryDataRouter>
      );

      // A clean draft: approval finds the order differs, and Generate again is still running when the commissioner goes Back.
      const choice = await approveIntoSeedOrderChoice(user);
      await user.click(within(choice).getByRole("button", { name: "Regenerate bracket" }));
      await confirmStep(user, "Generate again");
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/playoffs/generate"))).toBe(true));
      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(paths.at(-1)).toBe("/profile"));

      // An unsaved timezone on Profile, then the generation finishes.
      await user.click(await screen.findByRole("tab", { name: "Settings" }));
      await user.selectOptions(screen.getByLabelText("Time zone"), "America/Los_Angeles");
      const draft = playoffBracketEnvelope("draft") as { playoff_bracket: Record<string, unknown> };
      await act(async () => {
        answerGenerate(jsonResponse({ playoff_bracket: { ...draft.playoff_bracket, id: "bracket-2" } }, { status: 201 }));
      });

      // It doesn't take the commissioner back to the playoffs (#746); Profile's Settings tab has its own address (#707).
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(paths.at(-1)).toBe("/profile?tab=settings");

      // Profile's own warning still guards its edits: Stay keeps them on Profile.
      await user.click(screen.getByRole("button", { name: "Leave Profile" }));
      const leaveDialog = await findLeaveDialog();
      expect(within(leaveDialog).getByText("You have unsaved changes to your time zone. Leave without saving?")).toBeTruthy();
      await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
      expect(paths.at(-1)).toBe("/profile?tab=settings");
      expect((screen.getByLabelText("Time zone") as HTMLSelectElement).value).toBe("America/Los_Angeles");
    });
  });

  it("keeps draft playoff routes private for non-managers", async () => {
    playoffPageFetch({ brackets: { "bracket-1": playoffBracketEnvelope("draft") }, role: "member" });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    expect(await screen.findByText("The bracket isn't out yet")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Seed order" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Playoff bracket" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve playoffs & complete the regular season" })).toBeNull();
  });

  it("renders the frozen regular-season summary route for approved playoffs", async () => {
    const snapshot = regularSeasonSnapshotEnvelope() as {
      regular_season_snapshot: {
        leaderboard: Array<Record<string, unknown>>;
        matches: Array<Record<string, unknown>>;
      };
    };
    // The server labels regular-season rounds "Round n"; players see Weeks (#686).
    snapshot.regular_season_snapshot.matches[0].round_label = "Round 1";
    snapshot.regular_season_snapshot.leaderboard.push({
      ...snapshot.regular_season_snapshot.leaderboard[0],
      seed_number: 2,
      user_id: "user-2",
      username: "member",
      display_name: null,
      match_record: "0-3",
      total_points: 1
    });
    snapshot.regular_season_snapshot.matches.push({
      ...snapshot.regular_season_snapshot.matches[0],
      id: "match-bye",
      status: "scheduled",
      is_bye: true,
      player_one_user_id: null,
      player_one_username: null,
      player_two_user_id: null,
      player_two_username: null,
      bye_user_id: "user-3",
      bye_username: "draft-fan",
      result_status: null,
      winner_user_id: null,
      winner_username: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      resolution_source: null
    });
    // The second seat wins 2-0: the winner's games come first (#676).
    snapshot.regular_season_snapshot.matches.push({
      ...snapshot.regular_season_snapshot.matches[0],
      id: "match-second-seat-win",
      winner_user_id: "user-2",
      winner_username: "member",
      player_one_game_wins: 0,
      player_two_game_wins: 2
    });
    playoffPageFetch({ brackets: { "bracket-1": playoffBracketEnvelope("published") }, role: "member", snapshot });

    renderAt("/seasons/season-1/playoffs/bracket-1/regular-season");

    expect(await screen.findByRole("heading", { name: "Final standings" })).toBeTruthy();
    await waitFor(() => {
      expect(within(screen.getByRole("navigation", { name: "main navigation" })).getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    });
    const plain = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, " ");
    const frozen = screen.getByText(/^Frozen /);
    expect(plain(frozen)).toBe("Frozen Sep 5, 8:05 AM, when the playoffs were approved");
    expect(plain(screen.getByText("Finalized").nextElementSibling)).toBe("Sep 5, 8:00 AM");
    expect(plain(screen.getByText("Jun 6 – Aug 29").previousElementSibling)).toBe("Regular season");
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}/)).toBeNull();
    // The seed preview's list is now the Seed column (#746).
    expect(screen.getAllByRole("row").map((row) => Array.from(row.children, plain))).toEqual([
      ["Rank", "Player", "Record", "Points", "Game wins", "Seed"],
      ["1", "Commissioner You", "3–0", "15", "6", "1"]
    ]);
    expect(within(screen.getByRole("combobox", { name: "Week" })).getByRole("option", { name: "Week 1" })).toBeTruthy();
    expect(screen.queryByText("Round 1")).toBeNull();
    const results = screen.getByRole("region", { name: "Results by week" });
    expect(within(results).getAllByRole("listitem").map((row) => Array.from(row.children, plain).join(" "))).toEqual([
      "commish def. member 2–1",
      // Past weeks keep the past tense.
      "draft-fan had a bye",
      "member def. commish 2–0"
    ]);
    // One h1, the navbar's (#684).
    expect(headingProblems()).toEqual([]);
  });

  it("names frozen match players by display name, looked up by user id in the snapshot's participants", async () => {
    const snapshot = regularSeasonSnapshotEnvelope() as {
      regular_season_snapshot: { matches: Array<Record<string, unknown>>; participants: unknown[] };
    };
    const [won] = snapshot.regular_season_snapshot.matches;
    const unplayed = {
      ...won,
      status: "scheduled",
      result_status: null,
      winner_user_id: null,
      winner_username: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      resolution_source: null
    };
    snapshot.regular_season_snapshot.participants = [
      { user_id: "user-1", username: "commish", display_name: "Commissioner" },
      { user_id: "user-2", username: "member", display_name: null },
      { user_id: "user-3", username: "draft-fan", display_name: "Draft Fan" },
      { user_id: "user-4", username: "twin-a", display_name: "Twin" },
      { user_id: "user-5", username: "twin-b", display_name: "Twin" }
    ];
    snapshot.regular_season_snapshot.matches.push(
      { ...unplayed, id: "match-pending", player_two_user_id: "user-3", player_two_username: "draft-fan" },
      {
        ...unplayed,
        id: "match-bye",
        is_bye: true,
        player_one_user_id: null,
        player_one_username: null,
        player_two_user_id: null,
        player_two_username: null,
        bye_user_id: "user-3",
        bye_username: "draft-fan"
      },
      // Player two wins, and both players share a display name.
      {
        ...won,
        id: "match-twins",
        player_one_user_id: "user-4",
        player_one_username: "twin-a",
        player_two_user_id: "user-5",
        player_two_username: "twin-b",
        winner_user_id: "user-5",
        winner_username: "twin-b",
        player_one_game_wins: 0,
        player_two_game_wins: 2
      },
      // A player missing from participants keeps the stored username.
      { ...unplayed, id: "match-missing", player_two_user_id: "user-6", player_two_username: "former-member" }
    );
    playoffPageFetch({ brackets: { "bracket-1": playoffBracketEnvelope("published") }, role: "member", snapshot });

    renderAt("/seasons/season-1/playoffs/bracket-1/regular-season");

    const results = await screen.findByRole("region", { name: "Results by week" });
    expect(
      within(results)
        .getAllByRole("listitem")
        .map((row) => Array.from(row.children, (part) => part.textContent).join(" "))
    ).toEqual([
      "Commissioner def. member 2–1",
      "Commissioner vs Draft Fan remained Scheduled",
      "Draft Fan had a bye",
      "Twin def. Twin 2–0",
      "Commissioner vs former-member remained Scheduled"
    ]);
  });

  it("opens the season rules in their own window, or in-page with a note when the browser blocks it", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(upcomingSeasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(withWeekOneBye(draftScheduleEnvelope())));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const opened = { focus: vi.fn() } as unknown as Window;
    vi.mocked(window.open).mockReturnValue(opened);

    renderAt("/seasons/season-1");

    await userEvent.click(await screen.findByRole("button", { name: "Season rules" }));
    expect(window.open).toHaveBeenCalledWith("/window/seasons/season-1/rules", "psl-rules", "popup,width=760,height=850");
    expect(opened.focus).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    vi.mocked(window.open).mockReturnValue(null);
    await userEvent.click(screen.getByRole("button", { name: "Season rules" }));
    const rulesDialog = screen.getByRole("dialog");
    expect(within(rulesDialog).getByText("Your browser blocked the window, so it's shown here.")).toBeTruthy();
    expect(within(rulesDialog).getByRole("region", { name: "League information" })).toBeTruthy();
  });

  // #543: every additional set, in the season's order.
  it.each([
    {
      sets: [
        { id: "set-2", code: "dft", name: "Draft Favorites" },
        { id: "set-3", code: "eoe", name: "Edge of Eternities" }
      ],
      label: "Additional sets",
      info: "Draft Favorites, Edge of Eternities",
      league: "Draft Favorites (DFT), Edge of Eternities (EOE)"
    },
    {
      sets: [{ id: "set-2", code: "dft", name: "Draft Favorites" }],
      label: "Additional set",
      info: "Draft Favorites",
      league: "Draft Favorites (DFT)"
    },
    { sets: [], label: "Additional set", info: "No additional set", league: null }
  ])("shows the season's additional sets: $label $info", async ({ sets, label, info, league }) => {
    const { season } = upcomingSeasonEnvelope() as { season: Record<string, unknown> };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(
        jsonResponse({
          season: {
            ...season,
            secondary_selected_set: sets[0] ?? null,
            secondary_selected_set_id: sets[0]?.id ?? null,
            additional_selected_sets: sets,
            additional_selected_set_ids: sets.map((set) => set.id)
          }
        })
      )
      .mockResolvedValueOnce(jsonResponse(withWeekOneBye(draftScheduleEnvelope())));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    expectSeasonInfoValue(await screen.findByRole("region", { name: "Upcoming season information" }), label, info);
    await userEvent.click(screen.getByRole("button", { name: "Season rules" }));
    const leagueInformation = within(screen.getByRole("dialog")).getByRole("region", { name: "League information" });
    if (league === null) {
      expect(within(leagueInformation).queryByText(/^Additional set/)).toBeNull();
    } else {
      expectSeasonInfoValue(leagueInformation, label, league);
    }
  });

  it("shows accepted members upcoming season information with draft schedule and no shuffle", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(upcomingSeasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(withWeekOneBye(draftScheduleEnvelope())));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerYourWeek();

    renderAt("/seasons/season-1");

    expect((await screen.findAllByRole("heading", { name: "Friday Sealed" })).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: /^My season pool/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^My season decks/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Season Vault / Decks" })).toBeNull();
    expect(screen.getByRole("button", { name: "Season rules" })).toBeTruthy();
    // The navbar's season title is the page's one h1; the sidebar and panel names are h2s (#684).
    expect(headingProblems()).toEqual([]);

    const info = screen.getByRole("region", { name: "Upcoming season information" });
    // The band's chip says where the season is (#785).
    expect(within(info).queryByText("Status")).toBeNull();
    expectSeasonInfoValue(info, "Selected set", "Foundations (FDN)");
    expectSeasonInfoValue(info, "Additional set", "Draft Favorites");
    expectSeasonInfoValue(info, "Regular season", "Jun 6 – Aug 29");
    expectSeasonInfoValue(info, "Playoff window", "Sep 5 – Sep 12");
    expectSeasonInfoValue(info, "Week start", "Saturday");
    expectSeasonInfoValue(info, "Participants", "2 of 8");
    expect(within(info).queryByText("Playoff slots")).toBeNull();
    expectSeasonInfoValue(info, "Playoffs", "All players · 8-player bracket");
    expectSeasonInfoValue(info, "Deck minimum", "40 cards");
    expectSeasonInfoValue(info, "Initial packs", "6");
    expectSeasonInfoValue(info, "Season packs", "12");
    expectSeasonInfoValue(info, "Additional season packs", "4");
    expectSeasonInfoValue(info, "Max copies", "No maximum");
    expect(within(info).queryByText("Lifecycle")).toBeNull();
    expect(within(info).queryByText("Timezone")).toBeNull();
    expect(within(info).queryByText("Pending invites")).toBeNull();
    expect(within(info).queryByText("Commissioner counted")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Season rules" }));
    const rulesDialog = screen.getByRole("dialog");
    for (const heading of ["Overview", "League Format", "Gameplay Rules", "Prizes", "Misc. Rules"]) {
      expect(within(rulesDialog).getByRole("heading", { name: heading })).toBeTruthy();
    }
    expect(headingProblems()).toEqual([]);
    expect(
      within(rulesDialog).getByText(/^Welcome to the Progressive Sealed League Season 4: Star Trek!/)
    ).toBeTruthy();
    const leagueInformation = within(rulesDialog).getByRole("region", { name: "League information" });
    expectSeasonInfoValue(leagueInformation, "Playoffs", "Sat, Sep 5, 2026 to Sat, Sep 12, 2026");
    expectSeasonInfoValue(
      leagueInformation,
      "Playoffs",
      "All players make the playoffs. With 8 players: an 8-player bracket."
    );
    expectSeasonInfoValue(leagueInformation, "Additional set", "Draft Favorites (DFT)");
    expect(within(rulesDialog).queryByText(/^Basic lands from/)).toBeNull();
    await userEvent.click(screen.getAllByRole("button", { name: "Close season rules" })[0]);

    const schedule = screen.getByRole("region", { name: "Draft schedule" });
    expect(within(schedule).getAllByText("Week 1")).toHaveLength(2);
    // Display names, as on every other page (#461).
    expect(within(schedule).getByRole("article", { name: "Match 1: Planeswalker vs Member" })).toBeTruthy();
    expect(within(schedule).getByRole("article", { name: "Bye: Draft Fan" }).textContent).toContain("Draft Fanhas a bye");
    expect(screen.queryByRole("button", { name: "Shuffle schedule" })).toBeNull();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/schedule?view=draft",
        expect.objectContaining({ credentials: "include" })
      );
      expect(fetchMock).not.toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/schedule?view=published",
        expect.objectContaining({ credentials: "include" })
      );
      expect(fetchMock).not.toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/standings",
        expect.objectContaining({ credentials: "include" })
      );
    });
  });

  it("refreshes the accepted member upcoming schedule while the season page stays open", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(upcomingSeasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(draftScheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(draftScheduleEnvelope("Member", "Planeswalker")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerSessionChecks();
    answerYourWeek();
    const addEventListenerSpy = vi.spyOn(window, "addEventListener");

    renderAt("/seasons/season-1");

    expect(await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" })).toBeTruthy();
    await waitFor(() => {
      expect(addEventListenerSpy).toHaveBeenCalledWith("focus", expect.any(Function));
    });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    expect(await screen.findByRole("article", { name: "Match 1: Member vs Planeswalker" })).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => (url as string).includes("/participants"))).toBe(false);
  });

  it("keeps the upcoming schedule after a failed background refresh and retries on the next one", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(upcomingSeasonEnvelope()))
      .mockResolvedValueOnce(jsonResponse(draftScheduleEnvelope()))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse(draftScheduleEnvelope("Member", "Planeswalker")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerSessionChecks();
    answerYourWeek();
    const addEventListenerSpy = vi.spyOn(window, "addEventListener");

    renderAt("/seasons/season-1");

    expect(await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" })).toBeTruthy();
    await waitFor(() => {
      expect(addEventListenerSpy).toHaveBeenCalledWith("focus", expect.any(Function));
    });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    expect(await screen.findByRole("article", { name: "Match 1: Member vs Planeswalker" })).toBeTruthy();
    expect(screen.queryByText("We could not refresh the upcoming schedule.")).toBeNull();
  });

  // #947: the upcoming schedule's refresh (on focus and every few minutes) numbered no request, so an older one that
  // answered last put the older pairings back. Each is numbered now, with the season's reload on return (#942).
  it("keeps a newer upcoming schedule refresh when an older one answers last (#947)", async () => {
    globalThis.fetch = vi.fn((url: string) =>
      Promise.resolve(
        jsonResponse(url.endsWith("/seasons/season-1") ? upcomingSeasonEnvelope() : draftScheduleEnvelope())
      )
    ) as unknown as typeof fetch;
    answerSessionChecks();
    answerYourWeek();

    renderAt("/seasons/season-1");
    expect(await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" })).toBeTruthy();
    const refreshes = holdAnswers((url) => url.endsWith("/seasons/season-1/schedule?view=draft"));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(refreshes).toHaveLength(2), RELOAD_WAIT);
    const [older, newer] = refreshes;

    await newer.land(jsonResponse(draftScheduleEnvelope("Member", "Planeswalker")));
    expect(screen.getByRole("article", { name: "Match 1: Member vs Planeswalker" })).toBeTruthy();
    await older.land(jsonResponse(draftScheduleEnvelope()));

    expect(screen.queryByRole("article", { name: "Match 1: Planeswalker vs Member" })).toBeNull();
    expect(screen.getByRole("article", { name: "Match 1: Member vs Planeswalker" })).toBeTruthy();
  });

  // #942: the page read the season once, so a tab left open as the season started or moved on kept the old stage.
  describe("a Season page left open while the season moves on (#942)", () => {
    // The page's server as the test moves the season on. Once the schedule is published, as at the start, the draft
    // view answers 404.
    function movingSeasonFetch(answers: { bracket?: unknown; draft: unknown; season: unknown }) {
      const pageFetch = seasonPageFetch(answers);
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (!String(input).endsWith("/schedule?view=draft")) {
          return pageFetch(input);
        }
        return answers.draft
          ? jsonResponse(answers.draft)
          : jsonResponse({ code: "schedule_not_found" }, { status: 404 });
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      return fetchMock;
    }
    const DRAFT_VIEW = "/seasons/season-1/schedule?view=draft";
    const band = () => screen.getByRole("region", { name: "Friday Sealed" });

    it("shows a fresh regular season's stage, not Upcoming", async () => {
      movingSeasonFetch({ draft: null, season: seasonWith({}) });

      renderAt("/seasons/season-1");

      expect(await screen.findByText("Regular season · Week 1 of 2", undefined, RELOAD_WAIT)).toBeTruthy();
      expect(within(band()).queryByText("Upcoming")).toBeNull();
    });

    it("moves to the regular season's page when the tab returns after the season started", async () => {
      const answers = { draft: draftScheduleEnvelope() as unknown, season: upcomingSeasonEnvelope() };
      const fetchMock = movingSeasonFetch(answers);

      renderAt("/seasons/season-1");
      expect(await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" }, RELOAD_WAIT)).toBeTruthy();
      expect(within(band()).getByText("Upcoming")).toBeTruthy();

      // Midnight in New York: Week 1 starts and the schedule is published.
      answers.season = seasonWith({});
      answers.draft = null;
      const requestsBefore = fetchMock.mock.calls.length;
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(requestsBefore), RELOAD_WAIT);
      expect(await screen.findByText("Regular season · Week 1 of 2", undefined, RELOAD_WAIT)).toBeTruthy();
      expect(within(band()).queryByText("Upcoming")).toBeNull();
      expect(screen.getByRole("article", { name: "Weekly Add" })).toBeTruthy();
      expect(screen.getByRole("region", { name: "Week 1 matches" })).toBeTruthy();
    });

    it("shows the playoff bracket when the tab returns after the playoffs started", async () => {
      const answers = { bracket: null as unknown, draft: null, season: seasonWith({}) };
      movingSeasonFetch(answers);

      renderAt("/seasons/season-1");
      expect(await screen.findByText("Regular season · Week 1 of 2", undefined, RELOAD_WAIT)).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Playoffs" })).toBeNull();

      answers.season = seasonWith({ lifecycle_phase: "playoffs" });
      answers.bracket = playoffBracketEnvelope("published");
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });

      const playoffs = await screen.findByRole("region", { name: "Playoffs" }, RELOAD_WAIT);
      expect(within(playoffs).getByRole("link", { name: "Open playoff page" })).toBeTruthy();
      expect(within(band()).getByText("Playoffs · Final")).toBeTruthy();
    });

    it("skips the upcoming schedule's poll in a hidden tab and reads it once on return", async () => {
      vi.useFakeTimers({ now: new Date(WEEK_ONE_NOW), shouldAdvanceTime: true });
      const fetchMock = movingSeasonFetch({ draft: draftScheduleEnvelope(), season: upcomingSeasonEnvelope() });

      renderAt("/seasons/season-1");
      expect(await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" }, RELOAD_WAIT)).toBeTruthy();
      expect(callsTo(fetchMock, DRAFT_VIEW)).toBe(1);

      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(callsTo(fetchMock, DRAFT_VIEW)).toBe(1);

      visibility.mockReturnValue("visible");
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(callsTo(fetchMock, DRAFT_VIEW)).toBe(2), RELOAD_WAIT);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(callsTo(fetchMock, DRAFT_VIEW)).toBe(2);
    });

    it("moves on from Upcoming in a tab left open over the start, with no return to it", async () => {
      vi.useFakeTimers({ now: new Date(WEEK_ONE_NOW), shouldAdvanceTime: true });
      const answers = { draft: draftScheduleEnvelope() as unknown, season: upcomingSeasonEnvelope() };
      const fetchMock = movingSeasonFetch(answers);

      renderAt("/seasons/season-1");
      expect(await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" }, RELOAD_WAIT)).toBeTruthy();
      // While the draft is there, the poll reads only the draft.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      await waitFor(() => expect(callsTo(fetchMock, DRAFT_VIEW)).toBe(2), RELOAD_WAIT);
      expect(callsTo(fetchMock, "/seasons/season-1")).toBe(1);

      // Midnight in New York: Week 1 starts and the schedule is published.
      answers.season = seasonWith({});
      answers.draft = null;
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

      expect(await screen.findByText("Regular season · Week 1 of 2", undefined, RELOAD_WAIT)).toBeTruthy();
      expect(within(band()).queryByText("Upcoming")).toBeNull();
      expect(screen.getByRole("article", { name: "Weekly Add" })).toBeTruthy();
    });

    const SEASON = "/seasons/season-1";
    const tick = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });

    // An upcoming season with no draft yet: the first poll's missing draft reloads the season once, and no more.
    async function emptyUpcomingPage() {
      vi.useFakeTimers({ now: new Date(WEEK_ONE_NOW), shouldAdvanceTime: true });
      const answers = { draft: null as unknown, season: upcomingSeasonEnvelope() };
      const fetchMock = movingSeasonFetch(answers);
      renderAt("/seasons/season-1");
      expect(await screen.findByRole("region", { name: "Friday Sealed" }, RELOAD_WAIT)).toBeTruthy();
      expect(within(band()).getByText("Upcoming")).toBeTruthy();
      await tick();
      await waitFor(() => expect(callsTo(fetchMock, SEASON)).toBe(2), RELOAD_WAIT);
      await tick();
      await waitFor(() => expect(callsTo(fetchMock, DRAFT_VIEW)).toBe(4), RELOAD_WAIT);
      expect(callsTo(fetchMock, SEASON)).toBe(2);
      return { answers, fetchMock };
    }

    it("moves on from Upcoming on the first return when a poll comes while the return's reload is out", async () => {
      const { answers } = await emptyUpcomingPage();

      // Midnight in New York: Week 1 starts. The player comes back just before a poll.
      answers.season = seasonWith({});
      const seasonReads = holdAnswers((url) => url.endsWith(SEASON));
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect(seasonReads).toHaveLength(1), RELOAD_WAIT);
      await tick();
      await seasonReads[0].land();

      expect(await screen.findByText("Regular season · Week 1 of 2", undefined, RELOAD_WAIT)).toBeTruthy();
      expect(within(band()).queryByText("Upcoming")).toBeNull();
      expect(screen.getByRole("article", { name: "Weekly Add" })).toBeTruthy();
    });

    it("moves on from Upcoming when a draft the return showed is published before the next poll", async () => {
      const { answers } = await emptyUpcomingPage();

      answers.draft = draftScheduleEnvelope();
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      expect(await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" }, RELOAD_WAIT)).toBeTruthy();

      // Midnight in New York: Week 1 starts and the schedule is published.
      answers.season = seasonWith({});
      answers.draft = null;
      await tick();

      expect(await screen.findByText("Regular season · Week 1 of 2", undefined, RELOAD_WAIT)).toBeTruthy();
      expect(screen.getByRole("article", { name: "Weekly Add" })).toBeTruthy();
    });

    it("reloads the season again on the next missing draft when its reload failed", async () => {
      vi.useFakeTimers({ now: new Date(WEEK_ONE_NOW), shouldAdvanceTime: true });
      const answers = { draft: null as unknown, season: upcomingSeasonEnvelope() };
      movingSeasonFetch(answers);
      renderAt("/seasons/season-1");
      expect(await screen.findByRole("region", { name: "Friday Sealed" }, RELOAD_WAIT)).toBeTruthy();

      // The season starts as the first poll finds no draft, and that poll's reload fails.
      answers.season = seasonWith({});
      const seasonReads = holdAnswers((url) => url.endsWith(SEASON));
      await tick();
      await waitFor(() => expect(seasonReads).toHaveLength(1), RELOAD_WAIT);
      await seasonReads[0].lose();
      expect(within(band()).getByText("Upcoming")).toBeTruthy();

      await tick();
      await waitFor(() => expect(seasonReads).toHaveLength(2), RELOAD_WAIT);
      await seasonReads[1].land();
      expect(await screen.findByText("Regular season · Week 1 of 2", undefined, RELOAD_WAIT)).toBeTruthy();
    });
  });

  it("still shows an error when the upcoming season fails its first load", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(upcomingSeasonEnvelope()))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1");

    expect(await screen.findByText("We could not load this season.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Draft schedule" })).toBeNull();
  });

  // The commissioner tools moved to the Commissioner portal's Manage Season section (#521).
  it("redirects the retired season details route to the season page", async () => {
    const paths: string[] = [];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("commissioner", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(standingsEnvelope()))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(playoffBracketEnvelope("published")))
      .mockResolvedValueOnce(jsonResponse(poolBreakdownEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/seasons/season-1/details", (path) => paths.push(path));

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/seasons/season-1");
    });
    expect(await screen.findByRole("region", { name: /^Week \d+ matches$/ })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Current season overview" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/participants"))).toBe(false);
  });

  // The playoff page draws the bracket the retired /details page did (#521).
  it("shows the play-in, its winner in the slot it won, the place it decided, and the byes", async () => {
    playoffPageFetch({ brackets: { "bracket-1": playInBracketEnvelope() }, role: "member", status: "scheduled" });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    expect(await screen.findByText("Seeds 1 and 2 have first-round byes.")).toBeTruthy();
    const players = (match: string) =>
      Array.from(screen.getByRole("article", { name: match }).querySelectorAll("b"), (name) => name.textContent);
    expect(players("Play-in")[1]).toBe("Member won");
    expect(document.querySelector(".psl-playoff-place")?.textContent).toContain("7th Place");
    // Seed 7 (Member) won the play-in and took seed 6's slot against seed 3 (Commissioner).
    expect(players("Quarterfinal 1")).toEqual(["Commissioner", "Member"]);
    // One h1, the navbar's: the cards and the bracket are h2s, matches h3s (#684).
    expect(headingProblems()).toEqual([]);
  });

  it.each([
    ["entered", "Awaiting confirmation"],
    ["tbd", "Time not set"],
    ["dispute", "Disputed"],
    [null, "Time not set"]
  ])("shows a playoff match with result status %s as %s", async (resultStatus, shown) => {
    // An entered result waits for confirmation on the playoff cards too (#498).
    const envelope = playInBracketEnvelope() as { playoff_bracket: { matches: Record<string, unknown>[] } };
    const [playIn, quarterfinal] = envelope.playoff_bracket.matches;
    playIn.result_status = "confirmed";
    quarterfinal.result_status = resultStatus;
    playoffPageFetch({ brackets: { "bracket-1": envelope }, role: "member", status: "scheduled" });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    const card = await screen.findByRole("article", { name: "Quarterfinal 1" });
    expect(within(card).getByText(shown).className).toContain("psl-season-status");
    // A match with a winner still shows the winner.
    const playInCard = screen.getByRole("article", { name: "Play-in" });
    expect(within(playInCard).getByText("Final")).toBeTruthy();
    expect(playInCard.querySelector(".is-winner b")?.textContent).toBe("Member won");
  });

  it("shows finalized playoff placements to season members without manager controls", async () => {
    playoffPageFetch({ brackets: { "bracket-1": playoffBracketEnvelope("finalized") }, role: "member", status: "completed" });

    renderAt("/seasons/season-1/playoffs/bracket-1");

    await waitFor(() => {
      expect(within(screen.getByRole("navigation", { name: "main navigation" })).getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    });
    expect(await screen.findByRole("heading", { name: "Commissioner is the Friday Sealed champion" })).toBeTruthy();
    const placements = within(screen.getByRole("region", { name: "Final placements" })).getAllByRole("listitem");
    expect(placements.map((place) => Array.from(place.children, (part) => part.textContent))).toEqual([
      ["Champion", "Commissioner", "Seed 1"],
      ["Runner-up", "Member", "Seed 2"]
    ]);
    const championship = screen.getByRole("article", { name: "Championship" });
    expect(Array.from(championship.querySelectorAll("b"), (name) => name.textContent)).toEqual(["Commissioner won", "Member"]);
    expect(screen.queryByRole("button", { name: "Generate playoff bracket" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Finalize season" })).toBeNull();
    // The champion, Final placements and the bracket are h2s, matches h3s (#684).
    expect(headingProblems()).toEqual([]);
  });

  it.each([
    {
      agreed: "Sun, Jun 7, 4:00 PM EDT",
      saved: "2026-06-07T23:30:00.000Z",
      savedAgreed: "Sun, Jun 7, 7:30 PM EDT",
      profileZone: null,
      weekEnds: "Fri, Jun 12, 11:59 PM EDT",
      zone: "America/New_York",
      zoneName: "EDT"
    },
    {
      agreed: "Sun, Jun 7, 1:00 PM PDT",
      saved: "2026-06-08T02:30:00.000Z",
      savedAgreed: "Sun, Jun 7, 7:30 PM PDT",
      profileZone: null,
      weekEnds: "Fri, Jun 12, 8:59 PM PDT",
      zone: "America/Los_Angeles",
      zoneName: "PDT"
    },
    {
      // A profile zone wins over the browser's: the label, the input and the saved UTC time all agree.
      agreed: "Sun, Jun 7, 1:00 PM PDT",
      saved: "2026-06-08T02:30:00.000Z",
      savedAgreed: "Sun, Jun 7, 7:30 PM PDT",
      profileZone: "America/Los_Angeles",
      weekEnds: "Fri, Jun 12, 8:59 PM PDT",
      zone: "America/New_York",
      zoneName: "PDT"
    }
  ])("renders the match and lets participants update agreed match time in $zone (profile zone $profileZone)", async ({
    agreed,
    saved,
    savedAgreed,
    profileZone,
    weekEnds,
    zone,
    zoneName
  }) => {
    switchTimeZone(zone);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["user"], profileZone))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(noResultResponse())
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchEnvelope(saved.replace(".000Z", "Z"))));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("heading", { name: "Planeswalker vs Member" })).toBeTruthy();
    await waitFor(() => {
      expect(within(screen.getByRole("navigation", { name: "main navigation" })).getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    });
    const band = screen.getByRole("region", { name: "Planeswalker vs Member" });
    expect(within(band).getByText("Week 1").parentElement?.textContent).toBe("Week 1 · Sat, Jun 6 – Fri, Jun 12");
    expect(screen.getByText("Agreed time").nextElementSibling?.textContent?.replace(/\s/g, " ")).toBe(agreed);
    expect(screen.getByText("Week ends").nextElementSibling?.textContent?.replace(/\s/g, " ")).toBe(weekEnds);
    // The time is set, so the form waits for Change time (#733).
    expect(screen.queryByRole("radiogroup", { name: "Day" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Change time" }));
    expect(screen.getByText(`your time, ${zoneName}`)).toBeTruthy();
    expect(pickedTime()[0]).toBe("Sunday, June 7");
    const agreedTimeInput = typeTime("19:30");
    // Leaving with the typed time unsaved asks first; Stay keeps it (#361).
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leave = await findLeaveDialog();
    expect(within(leave).getByText("You have an unsaved agreed time. Leave without saving?")).toBeTruthy();
    await user.click(within(leave).getByRole("button", { name: "Stay" }));
    expect(agreedTimeInput.value).toBe("19:30");
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    expect((await findStepDialog("Save agreed time")).textContent?.replace(/\s/g, " ")).toContain(
      `Save the agreed time: ${savedAgreed}? Member gets a notification.`
    );
    await confirmStep(user, "Save agreed time");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        expect.objectContaining({
          body: JSON.stringify({ agreed_match_time_at: saved }),
          method: "PUT"
        })
      );
    });
    expect((await screen.findByText(/^Agreed time saved/)).textContent?.replace(/\s/g, " ")).toBe(
      `Agreed time saved: ${savedAgreed}. Member was notified.`
    );
    expect(screen.getByText("Agreed time").nextElementSibling?.textContent?.replace(/\s/g, " ")).toBe(savedAgreed);
    // The saved UTC time comes back as the same wall-clock time in the same zone.
    await user.click(screen.getByRole("button", { name: "Change time" }));
    expect(screen.getByText(`your time, ${zoneName}`)).toBeTruthy();
    expect(pickedTime()).toEqual(["Sunday, June 7", "19:30"]);
    // A regular-season match keeps its week after the save (#686).
    expect(within(band).getByText("Week 1")).toBeTruthy();
  });

  // Berlin's clocks fall back from 03:00 to 02:00 on Sunday, Oct 31, 2027, so 02:30 happens twice.
  it.each([
    ["2027-10-31T00:30:00Z", "Europe/Berlin", "America/New_York", "GMT+2"],
    ["2027-10-31T00:30:00Z", null, "Europe/Berlin", "GMT+2"],
    ["2027-10-31T01:30:00Z", "Europe/Berlin", "America/New_York", "GMT+1"],
    ["2027-10-31T01:30:00Z", null, "Europe/Berlin", "GMT+1"]
  ])("keeps the stored agreed time %s when saved unedited (profile zone %s, browser zone %s)", async (stored, profileZone, browserZone, zoneName) => {
    switchTimeZone(browserZone);
    const fetchMock = futureMatchFetchMock(stored, profileZone, "2027-10-30").mockResolvedValueOnce(
      jsonResponse(matchEnvelope(stored))
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    expect(pickedTime()).toEqual(["Sunday, October 31", "02:30"]);
    // The label names the stored occurrence's offset, not the first one's.
    expect(screen.getByText(`your time, ${zoneName}`)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await confirmStep(user, "Save agreed time");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        expect.objectContaining({
          body: JSON.stringify({ agreed_match_time_at: new Date(stored).toISOString() }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText(/^Agreed time saved:/)).toBeTruthy();
  });

  it("refuses an agreed time in the hour the clocks skip, without saving or clearing", async () => {
    // New York's clocks spring forward from 02:00 EST to 03:00 EDT on Sunday, Mar 14, 2027.
    vi.useFakeTimers({ now: new Date("2026-12-02T17:00:00Z"), toFake: ["Date"] });
    const fetchMock = futureMatchFetchMock("2027-03-13T20:00:00Z", null, "2027-03-13");
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    await user.click(dayButton("Sunday, March 14"));
    const agreedTimeInput = typeTime("02:30");

    expect(
      await screen.findByText("2:30 AM doesn't exist on Sun, Mar 14 in EST because the clocks change. Pick another time.")
    ).toBeTruthy();
    expect(agreedTimeInput.getAttribute("aria-invalid")).toBe("true");
    expect(timeLines()).toEqual(["Sun, Mar 14 at 2:30 AM", "The clocks skip this time"]);
    expect(screen.getByRole("button", { name: "Save agreed time" })).toHaveProperty("disabled", true);
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toBe(false);
  });

  it("clears the agreed time with Clear time, its own action (#737)", async () => {
    const fetchMock = futureMatchFetchMock("2027-03-13T20:00:00Z", null, "2027-03-13").mockResolvedValueOnce(
      jsonResponse(matchEnvelope(null))
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    expect(pickedTime()).toEqual(["Saturday, March 13", "15:00"]);
    // Before the match starts, the agreed card clears the time (#795).
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Clear time" }));
    await confirmStep(user, "Clear time");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        expect.objectContaining({ body: JSON.stringify({ agreed_match_time_at: null }), method: "PUT" })
      );
    });
    expect(await screen.findByText("Agreed time cleared.")).toBeTruthy();
    // With no time, the picker asks for one again, empty.
    expect(pickedTime()).toEqual([null, null]);
  });

  it("saves an agreed date without a time and shows it as the date alone", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T12:00:00Z"), toFake: ["Date"] });
    const fetchMock = futureMatchFetchMock(null, null).mockResolvedValueOnce(
      jsonResponse(matchEnvelope(null, "2026-06-09"))
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("radio", { name: "Tuesday, June 9" }));
    expect(screen.getByText("Agreed time").nextElementSibling?.textContent).toBe("Not set");
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    expect((await findStepDialog("Save agreed time")).textContent).toContain(
      "Save the agreed day: Tue, Jun 9, any time? Result entry opens at the start of the day, New York time. Member gets a notification."
    );
    await confirmStep(user, "Save agreed time");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        expect.objectContaining({
          body: JSON.stringify({ agreed_match_date: "2026-06-09", agreed_match_time_at: null }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("Agreed time saved: Tue, Jun 9, any time. Member was notified.")).toBeTruthy();
    expect(timeLines()[0]).toBe("Tue, Jun 9, any time");
    await user.click(screen.getByRole("button", { name: "Change time" }));
    expect(pickedTime()).toEqual(["Tuesday, June 9", "Just the day"]);
  });

  // The picker shows a timed agreement's day in the viewer's zone; Just the day, with no other day picked, moves to the
  // agreement's New York date, which locks the Weekly Add (#527 review R2).
  it.each([
    // 12:30 AM EDT on Thu, Jun 3 is 9:30 PM PDT on Wed, Jun 2.
    { zone: "America/Los_Angeles", stored: "2027-06-03T04:30:00Z", shownDay: "Wednesday, June 2", leagueDate: "2027-06-03", leagueDay: "Thursday, June 3" },
    // 12:30 PM EDT on Wed, Jun 2 is 1:30 AM JST on Thu, Jun 3.
    { zone: "Asia/Tokyo", stored: "2027-06-02T16:30:00Z", shownDay: "Thursday, June 3", leagueDate: "2027-06-02", leagueDay: "Wednesday, June 2" },
    // At the week's edges the shown date is outside the New York week (#780 R7): 12:30 AM EDT on Sat, May 29, its
    // first day, is 9:30 PM PDT on Fri, May 28; 11:30 PM EDT on Fri, Jun 4, its last, is 12:30 PM JST on Sat, Jun 5.
    { zone: "America/Los_Angeles", stored: "2027-05-29T04:30:00Z", shownDay: "Friday, May 28", leagueDate: "2027-05-29", leagueDay: "Saturday, May 29" },
    { zone: "Asia/Tokyo", stored: "2027-06-05T03:30:00Z", shownDay: "Saturday, June 5", leagueDate: "2027-06-04", leagueDay: "Friday, June 4" },
    // 11:30 PM CDT on Fri, May 28 is also that first day; a button shows for it only while the saved time is on it (#795).
    { zone: "America/Chicago", stored: "2027-05-29T04:30:00Z", shownDay: "Friday, May 28", leagueDate: "2027-05-29", leagueDay: "Saturday, May 29" }
  ])("keeps the agreed New York date when a viewer in $zone picks Just the day", async ({ zone, stored, shownDay, leagueDate, leagueDay }) => {
    switchTimeZone(zone);
    const fetchMock = futureMatchFetchMock(stored, null, "2027-05-29").mockResolvedValueOnce(
      jsonResponse(matchEnvelope(null, leagueDate))
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    expect(pickedTime()[0]).toBe(shownDay);
    await user.click(screen.getByRole("radio", { name: "Just the day" }));
    expect(pickedTime()).toEqual([leagueDay, "Just the day"]);
    // A time again is on the saved day again.
    typeTime("21:15");
    expect(pickedTime()).toEqual([shownDay, "21:15"]);
    await user.click(screen.getByRole("radio", { name: "Just the day" }));
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    const [weekday, month, day] = leagueDay.split(/,? /);
    expect((await findStepDialog("Save agreed time")).textContent).toContain(
      `Save the agreed day: ${weekday.slice(0, 3)}, ${month.slice(0, 3)} ${day}, any time?`
    );
    await confirmStep(user, "Save agreed time");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        expect.objectContaining({
          body: JSON.stringify({ agreed_match_date: leagueDate, agreed_match_time_at: null }),
          method: "PUT"
        })
      );
    });
  });

  it("sends a day the player picked, with Just the day, as picked", async () => {
    switchTimeZone("America/Los_Angeles");
    const fetchMock = futureMatchFetchMock("2027-06-03T04:30:00Z", null, "2027-05-29").mockResolvedValueOnce(
      jsonResponse(matchEnvelope(null, "2027-06-04"))
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    await user.click(dayButton("Friday, June 4"));
    await user.click(screen.getByRole("radio", { name: "Just the day" }));
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    expect((await findStepDialog("Save agreed time")).textContent).toContain("Save the agreed day: Fri, Jun 4, any time?");
    await confirmStep(user, "Save agreed time");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        expect.objectContaining({
          body: JSON.stringify({ agreed_match_date: "2027-06-04", agreed_match_time_at: null }),
          method: "PUT"
        })
      );
    });
  });

  // A timed agreement is a moment in the New York week; a date alone is a New York day (#780 R7).
  it.each([
    // Sat, May 29 - Fri, Jun 4 in New York runs from 9:00 PM Fri, May 28 to 8:59 PM Fri, Jun 4 in Los Angeles.
    {
      zone: "America/Los_Angeles",
      days: ["Friday, May 28", "Friday, June 4"],
      // 10:00 PM PDT on Fri, Jun 4 is 1:00 AM EDT on Sat, Jun 5, after the week.
      outside: ["Friday, June 4", "22:00"],
      refused: "The week ends Fri, Jun 4 at 8:59 PM PDT. Pick an earlier time.",
      dateOnly: "Friday, May 28",
      // 9:30 PM PDT on Fri, May 28 is 12:30 AM EDT on Sat, May 29, the week's first day.
      inside: ["Friday, May 28", "21:30"],
      insideAt: "2027-05-29T04:30:00.000Z"
    },
    // The same week runs from 1:00 PM Sat, May 29 to 12:59 PM Sat, Jun 5 in Tokyo.
    {
      zone: "Asia/Tokyo",
      days: ["Saturday, May 29", "Saturday, June 5"],
      // 12:00 PM JST on Sat, May 29 is 11:00 PM EDT on Fri, May 28, before the week.
      outside: ["Saturday, May 29", "12:00"],
      refused: "The week starts Sat, May 29 at 1:00 PM GMT+9. Pick a later time.",
      dateOnly: "Saturday, June 5",
      // 12:30 PM JST on Sat, Jun 5 is 11:30 PM EDT on Fri, Jun 4, the week's last day.
      inside: ["Saturday, June 5", "12:30"],
      insideAt: "2027-06-05T03:30:00.000Z"
    }
  ])("offers a viewer in $zone every day of the New York week and refuses a time or day outside it", async ({ zone, days, outside, refused, dateOnly, inside, insideAt }) => {
    switchTimeZone(zone);
    const fetchMock = futureMatchFetchMock(null, null, "2027-05-29").mockResolvedValueOnce(
      jsonResponse(matchEnvelope(insideAt))
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const offered = within(await screen.findByRole("radiogroup", { name: "Day" })).getAllByRole("radio");
    expect(offered).toHaveLength(8);
    expect([offered[0], offered[7]].map((day) => day.getAttribute("aria-label"))).toEqual(days);
    const save = screen.getByRole("button", { name: "Save agreed time" });
    await user.click(dayButton(outside[0]));
    typeTime(outside[1]);
    expect(screen.getByRole("alert").textContent?.replace(/\s/g, " ")).toBe(refused);
    expect(save).toHaveProperty("disabled", true);
    await user.click(dayButton(dateOnly));
    await user.click(screen.getByRole("radio", { name: "Just the day" }));
    expect(screen.getByText("That day is outside Week 1 (Sat, May 29 – Fri, Jun 4). Pick another day.")).toBeTruthy();
    expect(save).toHaveProperty("disabled", true);
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(dayButton(inside[0]));
    typeTime(inside[1]);
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await confirmStep(user, "Save agreed time");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        expect.objectContaining({ body: JSON.stringify({ agreed_match_time_at: insideAt }), method: "PUT" })
      );
    });
  });

  it("returns to the Commissioner portal when match entry opens from Commissioner", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("commissioner", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("confirmed", [resultSubmissionEnvelope("Close games.")])));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();

    renderAt("/seasons/season-1/matches/match-1?from=commissioner");

    expect(await screen.findByRole("heading", { name: "Planeswalker vs Member" })).toBeTruthy();
    const backLink = screen.getByRole("link", { name: "Back to Commissioner portal" });
    expect(backLink.getAttribute("href")).toBe("/commissioner");
  });

  it("locks deck and result entry until the scheduled match time starts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", "2099-06-07T20:00:00Z")))
      .mockResolvedValueOnce(noResultResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("heading", { name: "Planeswalker vs Member" })).toBeTruthy();
    expect(await screen.findByText("Result entry opens at the match time")).toBeTruthy();
    expect(deckNote("Planeswalker")).toBe("You pick it when you enter the result");
    expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();
  });

  it.each([
    ["2026-09-06T20:00:00Z", "2026-09-06", false],
    [null, null, true],
    // A date agreed without a time starts at 12:00 AM New York: 4:00 AM UTC on Sep 7.
    [null, "2026-09-07", false],
    [null, "2026-09-08", true]
  ])("locks playoff result entry until the agreed time %s (date %s) has passed", async (agreedAt, agreedOn, locked) => {
    vi.useFakeTimers({ now: new Date("2026-09-07T12:00:00Z"), toFake: ["Date"] });
    const bracket = playoffBracketEnvelope("published") as {
      playoff_bracket: { matches: Record<string, unknown>[] };
    };
    Object.assign(bracket.playoff_bracket.matches[0], {
      agreed_match_time_at: agreedAt,
      agreed_match_date: agreedOn,
      agreed_match_time_set_by_user_id: agreedOn ? "user-1" : null
    });
    const responseFor = (url: string): Response => {
      if (url.includes("/matches/match-5/result")) {
        return noResultResponse();
      }
      if (url.includes("/decks/")) {
        return jsonResponse(seasonDecksEnvelope());
      }
      if (url.includes("/schedule")) {
        return jsonResponse(scheduleEnvelope());
      }
      if (url.includes("/playoffs")) {
        return jsonResponse(bracket);
      }
      if (url.includes("/participants")) {
        return jsonResponse(participantsResponse(false));
      }
      if (url.endsWith("/seasons/season-1")) {
        return jsonResponse(seasonEnvelope("member", "active"));
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) => Promise.resolve().then(() => responseFor(url)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();

    renderAt("/seasons/season-1/matches/match-5");

    expect(await screen.findByRole("heading", { name: "Commissioner vs Member" })).toBeTruthy();
    if (locked) {
      expect(await screen.findByText("Result entry opens at the match time")).toBeTruthy();
      expect(deckNote("Commissioner")).toBe("You pick it when you enter the result");
    } else {
      expect(await screen.findByRole("button", { name: "Submit result" })).toBeTruthy();
      expect(deckNote("Commissioner")).toBe("Pick it in the result form");
      expect(screen.queryByText("Result entry opens at the match time")).toBeNull();
    }
  });

  it("names a playoff match's round and its dates before and after saving an agreed time (#686, #739)", async () => {
    vi.useFakeTimers({ now: new Date("2026-09-07T12:00:00Z"), toFake: ["Date"] });
    // The server's version of the saved match carries the playoff round's label and date.
    const savedMatch = {
      match: {
        id: "match-5",
        round_number: 2,
        round_label: "Playoff Round 2",
        round_start_date: "2026-09-12",
        status: "scheduled",
        is_bye: false,
        player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
        player_two: { id: "user-2", username: "member", display_name: "Member" },
        bye_player: null,
        agreed_match_time_at: null,
        agreed_match_date: "2026-09-13",
        agreed_match_time_set_by_user_id: "user-1"
      }
    };
    const responseFor = (url: string): Response => {
      if (url.includes("/matches/match-5/agreed-time")) {
        return jsonResponse(savedMatch);
      }
      if (url.includes("/matches/match-5/result")) {
        return noResultResponse();
      }
      if (url.includes("/decks/")) {
        return jsonResponse(seasonDecksEnvelope());
      }
      if (url.includes("/schedule")) {
        return jsonResponse(scheduleEnvelope());
      }
      if (url.includes("/playoffs")) {
        return jsonResponse(playoffBracketEnvelope("published"));
      }
      if (url.includes("/participants")) {
        return jsonResponse(participantsResponse(false));
      }
      if (url.endsWith("/seasons/season-1")) {
        return jsonResponse(seasonEnvelope("member", "active"));
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) => Promise.resolve().then(() => responseFor(url)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-5");

    expect(await screen.findByRole("heading", { name: "Commissioner vs Member" })).toBeTruthy();
    const band = screen.getByRole("region", { name: "Commissioner vs Member" });
    expect(within(band).getByText("Championship").parentElement?.textContent).toBe("Championship · Sat, Sep 12 – Fri, Sep 18");
    expect(screen.getByText("Round ends")).toBeTruthy();
    expect(screen.queryByText("Week ends")).toBeNull();

    expect(screen.getByText("Round ends").nextElementSibling?.textContent).toBe("Fri, Sep 18, 11:59 PM EDT");
    await user.click(dayButton("Sunday, September 13"));
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await confirmStep(user, "Save agreed time");

    expect(await screen.findByText("Agreed time saved: Sun, Sep 13, any time. Member was notified.")).toBeTruthy();
    expect(within(band).getByText("Championship").parentElement?.textContent).toBe("Championship · Sat, Sep 12 – Fri, Sep 18");
    expect(timeLines()[0]).toBe("Sun, Sep 13, any time");
    expect(screen.queryByText("Week ends")).toBeNull();
  });

  it("unlocks deck entry once the sandbox clock passes the scheduled match time", async () => {
    // Real time is an hour before the match; the sandbox clock runs two hours ahead.
    vi.useFakeTimers({ now: new Date("2026-06-07T19:00:00Z"), toFake: ["Date"] });
    window.localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(2 * 3600));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", "2026-06-07T20:00:00Z")))
      .mockResolvedValueOnce(noResultResponse())
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("heading", { name: "Planeswalker vs Member" })).toBeTruthy();
    expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();
    expect(deckNote("Planeswalker")).toBe("Pick it in the result form");
  });

  it("shows the Commissioner panel when a commissioner opens the plain match link (#736)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["user"], null, ["results.write", "matches.write"]))
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("commissioner", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("disputed", [resultSubmissionEnvelope("Close games.")])))
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("heading", { name: "Planeswalker vs Member" })).toBeTruthy();
    const panel = await screen.findByRole("region", { name: "Commissioner" });
    // The panel's actions show once the result reads (#780).
    expect(await within(panel).findByRole("button", { name: "Resolve with Planeswalker's entry" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Reset result" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Result" })).getByText("Disputed")).toBeTruthy();
  });

  it("lets the first player enter the result, then edit or withdraw it until it is answered", async () => {
    const editedEntry = resultSubmissionEnvelope("Kept my note.", {
      player_two_game_wins: 1,
      updated_at: "2026-06-07T21:00:00Z"
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(noResultResponse())
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()))
      .mockResolvedValueOnce(
        jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Kept my note.")]), { status: 201 })
      )
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [editedEntry])))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("heading", { name: "Enter the result" })).toBeTruthy();
    expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Deck played (optional)"), "deck-1");
    await user.click(screen.getByRole("radio", { name: /^Planeswalker/ }));
    await user.click(screen.getByRole("radio", { name: "2–0" }));
    await user.type(screen.getByLabelText("Note (optional)"), "Kept my note.");
    await user.click(screen.getByRole("button", { name: "Submit result" }));
    // Submit result asks first; Cancel keeps the form as it was (#361).
    const submitDialog = await findStepDialog("Submit result");
    expect(within(submitDialog).getByText("Submit this result: Planeswalker won 2–0?")).toBeTruthy();
    await user.click(within(submitDialog).getByRole("button", { name: "Cancel" }));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Kept my note.");
    await user.click(screen.getByRole("button", { name: "Submit result" }));
    await confirmStep(user, "Submit result");
    expect(await screen.findByText("Result submitted.")).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/matches/match-1/result",
        expect.objectContaining({
          body: JSON.stringify({
            winner_user_id: "user-1",
            player_one_game_wins: 2,
            player_two_game_wins: 0,
            note: "Kept my note.",
            season_deck_id: "deck-1"
          }),
          method: "POST"
        })
      );
    });
    expect(await findOwnEntry("Planeswalker won 2–0")).toBeTruthy();
    expect(screen.getByText("Kept my note.")).toBeTruthy();
    expect(
      paragraph(`Waiting for Member to confirm. It confirms on its own on ${ENTRY_DEADLINE_TEXT} unless Member disputes it.`)
    ).toBeTruthy();
    expect(screen.queryByText("Waiting for opponent submission.")).toBeNull();
    expect(screen.queryByText("Your submitted result is locked.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();

    // Edit reopens the form filled in with the entry.
    await user.click(screen.getByRole("button", { name: "Edit result" }));
    expect((screen.getByLabelText("Deck played (optional)") as HTMLSelectElement).value).toBe("deck-1");
    expect(pickedWinner()).toBe("user-1");
    expect(pickedScore()).toBe("2-0");
    expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Kept my note.");
    await user.click(screen.getByRole("radio", { name: "2–1" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(within(await findStepDialog("Save changes")).getByText("Save your changed result: Planeswalker won 2–1?")).toBeTruthy();
    await confirmStep(user, "Save changes");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/matches/match-1/result",
        expect.objectContaining({
          body: JSON.stringify({
            winner_user_id: "user-1",
            player_one_game_wins: 2,
            player_two_game_wins: 1,
            note: "Kept my note.",
            season_deck_id: "deck-1",
            entry_version: ENTRY_VERSION
          }),
          method: "PATCH"
        })
      );
    });
    expect(await findOwnEntry("Planeswalker won 2–1")).toBeTruthy();
    expect(screen.getByText("Result updated.")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Withdraw" }));
    // Withdrawing can be undone by entering again, so it isn't styled as dangerous (#738).
    const withdrawDialog = await findStepDialog("Withdraw result");
    expect(within(withdrawDialog).getByRole("button", { name: "Withdraw result" }).className).not.toContain("is-danger");
    await confirmStep(user, "Withdraw result");

    // Withdraws the version the edit saved, which is the one shown.
    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/matches/match-1/result?entry_version=2026-06-07T21%3A00%3A00Z",
        expect.objectContaining({ method: "DELETE" })
      );
    });
    expect(await screen.findByText("Result withdrawn.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Enter the result" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit result" })).toBeTruthy();
  });

  it("keeps an entry's deleted deck as its choice when an edit changes only the score (#511)", async () => {
    // The deck was deleted after the entry, so it can't be picked again: the entry keeps its name.
    const entry = resultSubmissionEnvelope("Kept my note.", { season_deck_id: null, season_deck_name: "Old Tempo" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [entry])))
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [entry])));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");
    await user.click(await screen.findByRole("button", { name: "Edit result" }));

    const deckSelect = screen.getByLabelText("Deck played (optional)") as HTMLSelectElement;
    expect(within(deckSelect).getByRole<HTMLOptionElement>("option", { name: "Old Tempo (deleted)" }).selected).toBe(true);
    expect(within(deckSelect).queryByRole("option", { name: "No deck" })).toBeNull();
    expect(within(deckSelect).getByRole("option", { name: "Week One Tempo" })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "2–1" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await confirmStep(user, "Save changes");

    // Keeping it sends no deck, which the server reads as keeping the stored one.
    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/matches/match-1/result",
        expect.objectContaining({
          body: JSON.stringify({
            winner_user_id: "user-1",
            player_one_game_wins: 2,
            player_two_game_wins: 1,
            note: "Kept my note.",
            season_deck_id: null,
            entry_version: ENTRY_VERSION
          }),
          method: "PATCH"
        })
      );
    });
    expect(await screen.findByText("Result updated.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Edit result" }));
    expect(
      within(screen.getByLabelText("Deck played (optional)")).getByRole<HTMLOptionElement>("option", {
        name: "Old Tempo (deleted)"
      }).selected
    ).toBe(true);
  });

  it("opens the leave warning on Back over a result's open confirm step, and Stay keeps both", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Kept my note.")])))
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope())) as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();
    // The browser's Back button.
    let goBack = () => undefined as void;
    function BackButton() {
      const navigate = useNavigate();
      goBack = () => void navigate(-1);
      return null;
    }
    render(
      <MemoryDataRouter initialEntries={["/", "/seasons/season-1/matches/match-1"]}>
        <BackButton />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await user.click(await screen.findByRole("button", { name: "Edit result" }));
    await user.click(screen.getByRole("radio", { name: "2–1" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await findStepDialog("Save changes");

    // #361: the leave warning is the dialog on top, so Stay can be clicked.
    act(() => goBack());
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
    expect(await findStepDialog("Save changes")).toBeTruthy();
    expect(pickedScore()).toBe("2-1");
  });

  describe.each([
    ["corrected", "submission-1"],
    ["withdrew and entered again", "submission-9"]
  ])("in a tab that still shows the entry the player %s in another one (#811)", (_case, newerId) => {
    const resultUrl = "/api/v1/seasons/season-1/matches/match-1/result";
    const newerEntry = resultSubmissionEnvelope("Fixed in my other tab.", {
      id: newerId,
      player_one_game_wins: 1,
      player_two_game_wins: 2,
      season_deck_id: null,
      season_deck_name: null,
      updated_at: "2026-06-07T21:00:00Z",
      winner_user_id: "user-2"
    });

    // The page loads the first entry; its write is refused, the reload finds the newer one, and the next write works.
    function renderOlderTab(saved: unknown) {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(verifiedUserResponse())
        .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
        .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
        .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Kept my note.")])))
        .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()))
        .mockResolvedValueOnce(
          jsonResponse({ error: { code: "result_entry_changed", message: "The result changed." } }, { status: 409 })
        )
        .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [newerEntry])))
        .mockResolvedValueOnce(jsonResponse(saved));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      answerStandings();
      renderAt("/seasons/season-1/matches/match-1");
      return fetchMock;
    }

    it("refuses Save changes, then edits the newer entry", async () => {
      const fetchMock = renderOlderTab(matchResultEnvelope("pending", [newerEntry]));
      const sentVersions = () =>
        fetchMock.mock.calls
          .filter(([, init]) => init?.method === "PATCH")
          .map(([, init]) => (JSON.parse(String(init?.body)) as { entry_version?: string }).entry_version);
      const user = userEvent.setup();

      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      await user.click(screen.getByRole("radio", { name: "2–1" }));
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await confirmStep(user, "Save changes");

      expect(await screen.findByText("The result was changed. Check it again.")).toBeTruthy();
      expect(sentVersions()).toEqual([ENTRY_VERSION]);
      expect(screen.queryByText("Result updated.")).toBeNull();
      if (newerId !== "submission-1") {
        // Entered again, it is another entry, so it shows instead of the old one's editor (#792).
        expect(await findOwnEntry("Member won 2–1")).toBeTruthy();
        await user.click(screen.getByRole("button", { name: "Edit result" }));
      }
      // The editor starts from the newer entry, so a save now builds on it.
      expect([pickedWinner(), pickedScore()]).toEqual(["user-2", "2-1"]);
      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Fixed in my other tab.");

      await user.type(screen.getByLabelText("Note (optional)"), " Sorry!");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await confirmStep(user, "Save changes");
      expect(await screen.findByText("Result updated.")).toBeTruthy();
      expect(sentVersions()).toEqual([ENTRY_VERSION, "2026-06-07T21:00:00Z"]);
    });

    it("refuses Withdraw, then withdraws the newer entry", async () => {
      const fetchMock = renderOlderTab(matchResultEnvelope("pending"));
      const withdrawals = () =>
        fetchMock.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([url]) => url as string);
      const user = userEvent.setup();

      await user.click(await screen.findByRole("button", { name: "Withdraw" }));
      await confirmStep(user, "Withdraw result");

      expect(await screen.findByText("The result was changed. Check it again.")).toBeTruthy();
      expect(await findOwnEntry("Member won 2–1")).toBeTruthy();
      expect(screen.getByText("Fixed in my other tab.")).toBeTruthy();
      expect(screen.queryByText("Result withdrawn.")).toBeNull();
      const seen = `${resultUrl}?${new URLSearchParams({ entry_version: ENTRY_VERSION })}`;
      expect(withdrawals()).toEqual([seen]);

      await user.click(screen.getByRole("button", { name: "Withdraw" }));
      await confirmStep(user, "Withdraw result");
      expect(await screen.findByText("Result withdrawn.")).toBeTruthy();
      expect(withdrawals()).toEqual([
        seen,
        `${resultUrl}?${new URLSearchParams({ entry_version: "2026-06-07T21:00:00Z" })}`
      ]);
    });
  });

  it("keeps a stale edit's step open with the error and the editor's edits when the result cannot be reloaded", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Kept my note.")])))
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()))
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "result_entry_changed", message: "The result changed." } }, { status: 409 })
      )
      .mockResolvedValueOnce(new Response("Server error", { status: 500 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");
    await user.click(await screen.findByRole("button", { name: "Edit result" }));
    await user.click(screen.getByRole("radio", { name: "2–1" }));
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await confirmStep(user, "Save changes");

    // The edit was refused as stale and the reload failed too: the step stays open and says so (#361).
    const step = await findStepDialog("Save changes");
    expect((await within(step).findByRole("alert")).textContent).toContain("The result was changed. Check it again.");
    expect(fetchMock).toHaveBeenCalledTimes(7);
    await user.click(within(step).getByRole("button", { name: "Cancel" }));
    expect(pickedScore()).toBe("2-1");
    expect(screen.queryByText("Result updated.")).toBeNull();
  });

  it("keeps an edited result through Cancel and a failed save, and warns before leaving it unsaved", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Kept my note.")])))
      .mockResolvedValueOnce(jsonResponse(seasonDecksEnvelope()))
      .mockResolvedValueOnce(jsonResponse({ error: { code: "server_error", message: "Boom" } }, { status: 500 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();
    const leaveWarns = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const patches = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH");
    const expectDraft = () => {
      expect(pickedScore()).toBe("2-1");
      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Kept my note. Changed.");
      expect((screen.getByLabelText("Deck played (optional)") as HTMLSelectElement).value).toBe("");
    };

    renderAt("/seasons/season-1/matches/match-1");
    await user.click(await screen.findByRole("button", { name: "Edit result" }));
    expect(leaveWarns()).toBe(false);
    await user.click(screen.getByRole("radio", { name: "2–1" }));
    await user.type(screen.getByLabelText("Note (optional)"), " Changed.");
    await user.selectOptions(screen.getByLabelText("Deck played (optional)"), "");

    // An edited result warns before leaving; Stay keeps the edits (#361).
    expect(leaveWarns()).toBe(true);
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have an unsaved result. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expectDraft();

    // Cancel in the confirm step keeps the editor and its edits, and sends nothing.
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await user.click(within(await findStepDialog("Save changes")).getByRole("button", { name: "Cancel" }));
    expectDraft();
    expect(patches()).toHaveLength(0);

    // A failed save keeps the step open with the error, and the editor with its edits.
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await confirmStep(user, "Save changes");
    expect(await within(await findStepDialog("Save changes")).findByRole("alert")).toBeTruthy();
    expect(patches()).toHaveLength(1);
    expect(screen.queryByText("Result updated.")).toBeNull();
    await user.click(within(await findStepDialog("Save changes")).getByRole("button", { name: "Cancel" }));
    expectDraft();
    expect(leaveWarns()).toBe(true);

    // The editor's own Cancel asks before it drops the edits (#738); then leaving no longer asks.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    expect(leaveWarns()).toBe(false);
  });

  describe("answering the other player's entry", () => {
    // Answers each request by method and path, so the order of the page's loads doesn't matter.
    function renderEntryAnswer(answer: (method: string, url: string) => Response | undefined) {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(verifiedUserResponse())
        .mockImplementation((url: string, init?: RequestInit) =>
        Promise.resolve().then(() => {
          const method = init?.method ?? "GET";
          const answered = answer(method, url);
          if (answered) {
            return answered;
          }
          if (url.endsWith("/seasons/season-1")) {
            return jsonResponse(seasonEnvelope("member", "scheduled"));
          }
          if (url.includes("/schedule")) {
            return jsonResponse(scheduleEnvelope());
          }
          if (url.includes("/decks/")) {
            return jsonResponse(seasonDecksEnvelope());
          }
          if (method === "GET" && url.endsWith("/matches/match-1/result")) {
            return jsonResponse(matchResultEnvelope("pending", [memberEntry()]));
          }
          throw new Error(`Unexpected request: ${method} ${url}`);
        })
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      answerStandings();
      renderAt("/seasons/season-1/matches/match-1");
      return fetchMock;
    }

    function lastCall(fetchMock: ReturnType<typeof vi.fn>, path: string) {
      return fetchMock.mock.calls.filter(([url]) => url === `/api/v1/seasons/season-1/matches/match-1/${path}`).at(-1);
    }

    it("shows the entered result with Confirm and Dispute instead of the form", async () => {
      renderEntryAnswer(() => undefined);

      expect(await findEntry("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(screen.getByText("GG.")).toBeTruthy();
      expect(
        paragraph(
          `Is this right? Confirm it, or dispute it and a commissioner decides. If you do nothing it confirms on its own on ${ENTRY_DEADLINE_TEXT}.`
        )
      ).toBeTruthy();
      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();
      expect((screen.getByLabelText("Deck you played (optional)") as HTMLSelectElement).value).toBe("");
      expect(screen.getByRole("button", { name: "Confirm result" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Dispute" })).toBeTruthy();
      expect(screen.queryByRole("group", { name: "Winner" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();
      // Member's deck stays hidden until the result is confirmed (#494).
      expect(deckNote("Planeswalker")).toBe("Pick it when you confirm or dispute");
      expect(deckNote("Member")).toBe("Shown when the result is confirmed");
    });

    it("confirms the version the player saw, with their deck", async () => {
      const confirmation = resultSubmissionEnvelope(null, {
        id: "submission-3",
        kind: "confirm",
        season_deck_id: "deck-1",
        updated_at: "2026-06-07T22:00:00Z"
      });
      const fetchMock = renderEntryAnswer((method, url) =>
        method === "POST" && url.endsWith("/result/confirm")
          ? jsonResponse(matchResultEnvelope("confirmed", [memberEntry(), confirmation]))
          : undefined
      );
      const user = userEvent.setup();

      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();
      await user.selectOptions(screen.getByLabelText("Deck you played (optional)"), "deck-1");
      await user.click(screen.getByRole("button", { name: "Confirm result" }));
      await confirmStep(user, "Confirm result");

      expect(await screen.findByText("Result confirmed.")).toBeTruthy();
      expect(lastCall(fetchMock, "result/confirm")?.[1]).toMatchObject({
        body: JSON.stringify({ entry_version: ENTRY_VERSION, season_deck_id: "deck-1" }),
        method: "POST"
      });
      // The confirmation shows in how it was decided, not as a score.
      const trail = screen.getByRole("list", { name: "How it was decided" });
      expect(within(trail).getAllByRole("listitem").map((line) => line.textContent)).toEqual([
        "Member entered Planeswalker won 2–0Sun, Jun 7, 4:30 PM EDT",
        "GG.",
        "Planeswalker confirmed itSun, Jun 7, 4:30 PM EDT"
      ]);
    });

    it.each([
      ["with a note", "He conceded game three.", "He conceded game three."],
      ["without a note", "", null]
    ])("disputes the version the player saw %s", async (_case, typed, sentNote) => {
      const dispute = resultSubmissionEnvelope(sentNote, {
        id: "submission-3",
        kind: "dispute",
        winner_user_id: null,
        player_one_game_wins: null,
        player_two_game_wins: null,
        season_deck_id: null,
        season_deck_name: null,
        has_deck: false
      });
      const fetchMock = renderEntryAnswer((method, url) =>
        method === "POST" && url.endsWith("/result/dispute")
          ? jsonResponse(matchResultEnvelope("disputed", [memberEntry(), dispute]))
          : undefined
      );
      const user = userEvent.setup();

      await user.click(await screen.findByRole("button", { name: "Dispute" }));
      if (typed) {
        await user.type(screen.getByLabelText("What happened? (optional)"), typed);
      }
      await user.click(screen.getByRole("button", { name: "Submit dispute" }));
      await confirmStep(user, "Submit dispute");

      expect(await screen.findByText("Dispute submitted.")).toBeTruthy();
      expect(lastCall(fetchMock, "result/dispute")?.[1]).toMatchObject({
        body: JSON.stringify({ entry_version: ENTRY_VERSION, season_deck_id: null, note: sentNote }),
        method: "POST"
      });
      expect(within(screen.getByRole("region", { name: "Result" })).getByText("Disputed")).toBeTruthy();
      // The dispute shows with its note, not as a score.
      const own = screen.getByText(/^You disputed ·/).closest(".psl-match-entry") as HTMLElement;
      expect(within(own).getByText("No score")).toBeTruthy();
      if (sentNote) {
        expect(within(own).getByText(sentNote)).toBeTruthy();
      }
    });

    it("says the result confirmed automatically when a dispute comes after the deadline (#638)", async () => {
      // Past the deadline the server confirms the entry instead and keeps no dispute.
      renderEntryAnswer((method, url) =>
        method === "POST" && url.endsWith("/result/dispute")
          ? jsonResponse(matchResultEnvelope("confirmed", [memberEntry()]))
          : undefined
      );
      const user = userEvent.setup();

      await user.click(await screen.findByRole("button", { name: "Dispute" }));
      await user.click(screen.getByRole("button", { name: "Submit dispute" }));
      await confirmStep(user, "Submit dispute");

      expect(
        await screen.findByText("The deadline to dispute had passed, so the result was confirmed automatically.")
      ).toBeTruthy();
      expect(screen.queryByText("Dispute submitted.")).toBeNull();
      expect(screen.getByRole("heading", { name: "How it was decided" })).toBeTruthy();
    });

    it("reloads with a message when the entry changed before the answer", async () => {
      let changed = false;
      renderEntryAnswer((method, url) => {
        if (method === "POST" && url.endsWith("/result/confirm")) {
          changed = true;
          return jsonResponse(
            { error: { code: "result_entry_changed", message: "The result was changed. Check it again." } },
            { status: 409 }
          );
        }
        if (changed && method === "GET" && url.endsWith("/matches/match-1/result")) {
          return jsonResponse(
            matchResultEnvelope("pending", [memberEntry({ player_two_game_wins: 1, updated_at: "2026-06-07T23:00:00Z" })])
          );
        }
        return undefined;
      });
      const user = userEvent.setup();

      await user.click(await screen.findByRole("button", { name: "Confirm result" }));
      await confirmStep(user, "Confirm result");

      expect(await screen.findByText("The result was changed. Check it again.")).toBeTruthy();
      expect(await findEntry("Member", "Planeswalker won 2–1")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Confirm result" })).toBeTruthy();
    });

    it("reloads into Confirm and Dispute when the other player entered first", async () => {
      let entered = false;
      renderEntryAnswer((method, url) => {
        if (method === "POST" && url.endsWith("/matches/match-1/result")) {
          entered = true;
          return jsonResponse(
            { error: { code: "result_already_entered", message: "The result was already entered. Confirm or dispute it." } },
            { status: 409 }
          );
        }
        if (method === "GET" && url.endsWith("/matches/match-1/result")) {
          return entered ? jsonResponse(matchResultEnvelope("pending", [memberEntry()])) : noResultResponse();
        }
        return undefined;
      });
      const user = userEvent.setup();

      await user.click(await screen.findByRole("radio", { name: /^Planeswalker/ }));
      await user.click(screen.getByRole("radio", { name: "2–0" }));
      await user.click(screen.getByRole("button", { name: "Submit result" }));
      await confirmStep(user, "Submit result");

      expect(await screen.findByText("The result was already entered. Confirm or dispute it.")).toBeTruthy();
      expect(await findEntry("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Confirm result" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();
    });
  });

  // The match page catches up by itself (#735): at the agreed time, when the tab comes back, when another
  // PSL window changes the match or a season deck, and at an entry's deadline.
  describe("keeping the match page current (#735)", () => {
    type LiveServer = {
      agreedAt: string;
      decks: unknown;
      matchStatus: "completed" | "scheduled";
      result: () => Response | Promise<Response>;
    };

    function liveServer(overrides: Partial<LiveServer> = {}): LiveServer {
      return {
        agreedAt: "2026-06-07T20:00:00Z",
        decks: seasonDecksEnvelope(),
        matchStatus: "scheduled",
        result: noResultResponse,
        ...overrides
      };
    }

    // Answers each request from the server's state at that moment, so a test changes it as another browser would.
    function renderLiveMatch(
      server: LiveServer,
      answer: (method: string, url: string) => Response | Promise<Response> | undefined = () => undefined
    ) {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(verifiedUserResponse())
        .mockImplementation((url: string, init?: RequestInit) =>
          Promise.resolve().then(() => {
            const method = init?.method ?? "GET";
            const answered = answer(method, url);
            if (answered) {
              return answered;
            }
            // The shell asks who is signed in on each return to the tab, and a save waits for that answer (#941).
            if (url === "/api/v1/auth/me") {
              return verifiedUserResponse();
            }
            if (url.endsWith("/seasons/season-1")) {
              return jsonResponse(seasonEnvelope("member", "scheduled"));
            }
            if (url.includes("/schedule")) {
              return jsonResponse(
                buildScheduleEnvelope("published", "Planeswalker", "Member", server.agreedAt, server.matchStatus)
              );
            }
            if (url.includes("/decks/")) {
              return jsonResponse(server.decks);
            }
            if (url.endsWith("/standings")) {
              return jsonResponse(standingsEnvelope());
            }
            if (method === "GET" && url.endsWith("/matches/match-1/result")) {
              return server.result();
            }
            throw new Error(`Unexpected request: ${method} ${url}`);
          })
        );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      answerStandings();
      renderAt("/seasons/season-1/matches/match-1");
      return fetchMock;
    }

    function loadCount(fetchMock: ReturnType<typeof vi.fn>, path: string): number {
      return fetchMock.mock.calls.filter(([url]) => (url as string).includes(path)).length;
    }

    function otherWindow(): BroadcastChannel {
      const channel = new BroadcastChannel("psl");
      onTestFinished(() => channel.close());
      return channel;
    }

    function renamedDecks(): unknown {
      const { decks } = seasonDecksEnvelope() as { decks: Record<string, unknown>[] };
      return { decks: decks.map((deck) => ({ ...deck, name: "Week One Control" })) };
    }

    function agreedTimeShown(): string | undefined {
      return screen.getByText("Agreed time").nextElementSibling?.textContent?.replace(/\s/g, " ");
    }

    // A real wait, long enough for a reload that should not happen to have landed.
    function settle(): Promise<void> {
      return act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    }

    it("opens result entry when the agreed time arrives, without a reload", async () => {
      vi.useFakeTimers({ now: new Date("2026-06-07T19:59:00Z"), shouldAdvanceTime: true });
      const fetchMock = renderLiveMatch(liveServer());

      expect(await screen.findByText("Result entry opens at the match time")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(await screen.findByRole("button", { name: "Submit result" })).toBeTruthy();
      expect(screen.queryByText("Result entry opens at the match time")).toBeNull();
      // The timer only shows the page again: the match and its result loaded once.
      expect(loadCount(fetchMock, "/schedule")).toBe(1);
      expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(1);
    });

    it.each([
      ["comes back into focus", () => window.dispatchEvent(new Event("focus"))],
      [
        "comes back into view",
        () => {
          vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
          return document.dispatchEvent(new Event("visibilitychange"));
        }
      ]
    ])("reloads the match and its result, without a loading state, when the tab %s", async (_, returnToTab) => {
      const server = liveServer();
      const fetchMock = renderLiveMatch(server);
      expect(await screen.findByRole("button", { name: "Submit result" })).toBeTruthy();

      // Meanwhile Member entered the result and moved the agreed time an hour later, in their own browser.
      let answerReload: () => void = () => undefined;
      server.result = () =>
        new Promise<Response>((resolve) => {
          answerReload = () => resolve(jsonResponse(matchResultEnvelope("pending", [memberEntry()])));
        });
      server.agreedAt = "2026-06-07T21:00:00Z";
      act(() => {
        returnToTab();
      });

      await waitFor(() => expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(2));
      // What was shown stays up while the result reloads.
      expect(screen.getByRole("button", { name: "Submit result" })).toBeTruthy();
      await act(async () => answerReload());

      expect(await findEntry("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();
      expect(agreedTimeShown()).toBe("Sun, Jun 7, 5:00 PM EDT");
      // With a result entered, the time is fixed (#737).
      expect(screen.queryByRole("button", { name: "Change time" })).toBeNull();
    });

    it("keeps the newer tab return's match and result when the older reload answers last (#951)", async () => {
      const server = liveServer();
      renderLiveMatch(server);
      expect(await screen.findByRole("button", { name: "Submit result" })).toBeTruthy();
      const reloads = holdAnswers((url) => url.includes("/schedule") || url.endsWith("/matches/match-1/result"));
      const sent = (part: string) => reloads.filter((reload) => reload.url.includes(part));
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect([sent("/schedule").length, sent("/result").length]).toEqual([1, 1]));
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await waitFor(() => expect([sent("/schedule").length, sent("/result").length]).toEqual([2, 2]));
      const [olderMatch, newerMatch] = sent("/schedule");
      const [olderResult, newerResult] = sent("/result");

      // Meanwhile Member entered the result and moved the agreed time an hour later: only the newer reload saw it.
      await newerMatch.land(
        jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", "2026-06-07T21:00:00Z", "scheduled"))
      );
      await newerResult.land(jsonResponse(matchResultEnvelope("pending", [memberEntry()])));
      expect(await findEntry("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(agreedTimeShown()).toBe("Sun, Jun 7, 5:00 PM EDT");
      await olderMatch.land(
        jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", "2026-06-07T20:00:00Z", "scheduled"))
      );
      await olderResult.land(noResultResponse());

      expect(entryShown("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(agreedTimeShown()).toBe("Sun, Jun 7, 5:00 PM EDT");
      expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();
    });

    it("reloads when another PSL window changes this match, and only this match", async () => {
      const server = liveServer();
      const fetchMock = renderLiveMatch(server);
      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();

      server.result = () => jsonResponse(matchResultEnvelope("pending", [memberEntry()]));
      const channel = otherWindow();
      channel.postMessage({ from: "other-window", matchId: "match-2", seasonId: "season-1", type: "match-result-changed" });
      channel.postMessage({ from: "other-window", matchId: "match-1", seasonId: "season-2", type: "match-result-changed" });
      channel.postMessage({ deckId: "deck-9", from: "other-window", name: "Elsewhere", seasonId: "season-2", type: "deck-renamed" });
      channel.postMessage({ deckIds: [], from: "other-window", seasonId: "season-2", type: "season-pool-changed" });
      await settle();

      expect(loadCount(fetchMock, "/schedule")).toBe(1);
      expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(1);
      expect(loadCount(fetchMock, "/decks/")).toBe(1);

      channel.postMessage({ from: "other-window", matchId: "match-1", seasonId: "season-1", type: "match-result-changed" });

      expect(await findEntry("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(loadCount(fetchMock, "/schedule")).toBe(2);
    });

    it("reloads the match and its result when the entry's deadline passes, so its automatic confirm shows", async () => {
      vi.useFakeTimers({ now: new Date("2026-06-08T03:59:00Z"), shouldAdvanceTime: true });
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [memberEntry()])) });
      renderLiveMatch(server);
      expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();

      server.result = () => jsonResponse(matchResultEnvelope("confirmed", [memberEntry()]));
      server.matchStatus = "completed";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(await screen.findByRole("heading", { name: "How it was decided" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Confirm result" })).toBeNull();
      expect(matchChip()).toBe("Final");
    });

    // The server's auto-confirm job runs every 5 minutes, so an entry is often still pending right at its deadline.
    async function passTheDeadlineStillPending(fetchMock: ReturnType<typeof vi.fn>) {
      expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      await waitFor(() => expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(2));
      expect(screen.getByRole("button", { name: "Confirm result" })).toBeTruthy();
    }

    it("reloads once more 5 minutes after the deadline when the entry is still pending, then stops", async () => {
      vi.useFakeTimers({ now: new Date("2026-06-08T03:59:00Z"), shouldAdvanceTime: true });
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [memberEntry()])) });
      const fetchMock = renderLiveMatch(server);
      await passTheDeadlineStillPending(fetchMock);

      // The job's next run confirmed it.
      server.result = () => jsonResponse(matchResultEnvelope("confirmed", [memberEntry()]));
      server.matchStatus = "completed";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });

      expect(await screen.findByRole("heading", { name: "How it was decided" })).toBeTruthy();
      expect(matchChip()).toBe("Final");
      expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(3);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30 * 60_000);
      });
      expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(3);
    });

    it("checks a pending entry only once after its deadline, never polling", async () => {
      vi.useFakeTimers({ now: new Date("2026-06-08T03:59:00Z"), shouldAdvanceTime: true });
      const fetchMock = renderLiveMatch(
        liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [memberEntry()])) })
      );
      await passTheDeadlineStillPending(fetchMock);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000);
      });
      await waitFor(() => expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(3));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30 * 60_000);
      });

      expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(3);
      expect(screen.getByRole("button", { name: "Confirm result" })).toBeTruthy();
    });

    it("tells other PSL windows when it changes the result or the agreed time", async () => {
      const server = liveServer();
      renderLiveMatch(server, (method, url) => {
        if (method === "POST" && url.endsWith("/matches/match-1/result")) {
          return jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()]));
        }
        if (method === "PUT" && url.endsWith("/agreed-time")) {
          return jsonResponse(matchEnvelope("2026-06-07T21:00:00Z"));
        }
        return undefined;
      });
      const heard: unknown[] = [];
      otherWindow().onmessage = (event: MessageEvent) => heard.push(event.data);
      const changed = expect.objectContaining({ matchId: "match-1", seasonId: "season-1", type: "match-result-changed" });
      const user = userEvent.setup();

      // The time first: a result fixes it (#737).
      await user.click(await screen.findByRole("button", { name: "Change time" }));
      typeTime("17:00");
      await user.click(screen.getByRole("button", { name: "Save agreed time" }));
      await confirmStep(user, "Save agreed time");
      expect(await screen.findByText(/^Agreed time saved:/)).toBeTruthy();
      await waitFor(() => expect(heard).toEqual([changed]));

      await user.click(screen.getByRole("radio", { name: /^Planeswalker/ }));
      await user.click(screen.getByRole("radio", { name: "2–0" }));
      await user.click(screen.getByRole("button", { name: "Submit result" }));
      await confirmStep(user, "Submit result");
      expect(await screen.findByText("Result submitted.")).toBeTruthy();
      await waitFor(() => expect(heard).toEqual([changed, changed]));
    });

    it.each([
      [
        "a deck renamed in this season",
        (channel: BroadcastChannel) =>
          channel.postMessage({
            deckId: "deck-1",
            from: "vault-window",
            name: "Week One Control",
            seasonId: "season-1",
            type: "deck-renamed"
          })
      ],
      [
        "a Weekly Add saved for this season",
        (channel: BroadcastChannel) =>
          channel.postMessage({ deckIds: ["deck-1"], from: "weekly-add-window", seasonId: "season-1", type: "season-pool-changed" })
      ],
      ["the tab comes back into focus", () => window.dispatchEvent(new Event("focus"))]
    ])("reloads the season decks after %s", async (_, change) => {
      const server = liveServer();
      renderLiveMatch(server);
      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();

      server.decks = renamedDecks();
      const channel = otherWindow();
      act(() => {
        change(channel);
      });

      expect(await screen.findByRole("option", { name: "Week One Control" })).toBeTruthy();
    });

    it("keeps unsaved typing through a background reload, then shows the reload once nothing is unsaved", async () => {
      const server = liveServer();
      renderLiveMatch(server);
      const user = userEvent.setup();
      await user.type(await screen.findByLabelText("Note (optional)"), "Close one.");
      await user.click(screen.getByRole("button", { name: "Change time" }));
      const agreedTimeInput = typeTime("18:30");

      // Member moves the agreed time an hour later.
      server.agreedAt = "2026-06-07T21:00:00Z";
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      await settle();

      // The result form being typed in stays, and so does the match it was opened for.
      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Close one.");
      expect(screen.getByRole("button", { name: "Submit result" })).toBeTruthy();
      expect(agreedTimeShown()).toBe("Sun, Jun 7, 4:00 PM EDT");

      await user.clear(screen.getByLabelText("Note (optional)"));

      await waitFor(() => expect(agreedTimeShown()).toBe("Sun, Jun 7, 5:00 PM EDT"));
      // The agreed time being typed stays, in its open form.
      expect(agreedTimeInput.value).toBe("18:30");
      expect(agreedTimeInput.isConnected).toBe(true);
    });

    const DAY_MS = 24 * 60 * 60 * 1000;

    function unavailable(): Response {
      return jsonResponse({ code: "service_unavailable" }, { status: 503 });
    }

    function focusTab() {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
    }

    // The body of the last request with this method to a path ending in `path`.
    function lastBody(fetchMock: ReturnType<typeof vi.fn>, method: string, path: string): unknown {
      const call = fetchMock.mock.calls
        .filter(([url, init]) => (url as string).endsWith(path) && (init as RequestInit | undefined)?.method === method)
        .at(-1);
      return JSON.parse(String((call?.[1] as RequestInit | undefined)?.body));
    }

    it("keeps a refresh's match when the page's first load answers after it", async () => {
      const server = liveServer();
      let scheduleLoads = 0;
      let releaseFirstSchedule: () => void = () => undefined;
      renderLiveMatch(server, (_, url) => {
        if (!url.includes("/schedule") || ++scheduleLoads > 1) {
          return undefined;
        }
        const firstAnswer = jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", server.agreedAt));
        return new Promise<Response>((resolve) => {
          releaseFirstSchedule = () => resolve(firstAnswer);
        });
      });
      await waitFor(() => expect(scheduleLoads).toBe(1));

      // While the first load is out, Member moves the agreed time and the entry is confirmed; the player comes back.
      server.agreedAt = "2026-06-07T21:00:00Z";
      server.matchStatus = "completed";
      server.result = () => jsonResponse(matchResultEnvelope("confirmed", [memberEntry()]));
      focusTab();
      await settle();
      act(() => releaseFirstSchedule());
      await settle();

      await waitFor(() => expect(matchChip()).toBe("Final"));
      expect(agreedTimeShown()).toBe("Sun, Jun 7, 5:00 PM EDT");
      expect(await screen.findByRole("heading", { name: "How it was decided" })).toBeTruthy();
    });

    it("keeps a refresh's result when the result's first load answers after it, and drops a time typed meanwhile once a result fixes it (#737)", async () => {
      const server = liveServer();
      let resultLoads = 0;
      let releaseFirstResult: () => void = () => undefined;
      renderLiveMatch(server, (method, url) => {
        if (method !== "GET" || !url.endsWith("/matches/match-1/result") || ++resultLoads > 1) {
          return undefined;
        }
        const firstAnswer = noResultResponse();
        return new Promise<Response>((resolve) => {
          releaseFirstResult = () => resolve(firstAnswer);
        });
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Change time" }));
      typeTime("18:30");
      expect(currentUnsavedChanges()).not.toBeNull();

      server.result = () => jsonResponse(matchResultEnvelope("pending", [memberEntry()]));
      focusTab();
      await settle();
      act(() => releaseFirstResult());
      await settle();

      expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();
      expect(entryShown("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Submit result" })).toBeNull();
      // The entry fixed the time, so the time being typed is gone and leaving doesn't warn about it.
      expect(screen.queryByRole("radiogroup", { name: "Time" })).toBeNull();
      await waitFor(() => expect(currentUnsavedChanges()).toBeNull());
    });

    it.each([
      ["the deck list", "the result"],
      ["the result", "the deck list"]
    ])(
      "keeps an untouched Edit form clean and saves the entry another window changed, when %s answers before %s",
      async (first, second) => {
        const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
        const held = new Map<string, () => void>();
        let isHolding = false;
        const fetchMock = renderLiveMatch(server, (method, url) => {
          if (method === "PATCH") {
            return jsonResponse(
              matchResultEnvelope("pending", [
                resultSubmissionEnvelope("Close games. Rematch soon.", {
                  player_two_game_wins: 1,
                  season_deck_id: null,
                  season_deck_name: null,
                  updated_at: "2026-06-07T22:00:00Z"
                })
              ])
            );
          }
          const name = url.includes("/decks/") ? "the deck list" : url.endsWith("/matches/match-1/result") ? "the result" : null;
          if (!isHolding || name === null) {
            return undefined;
          }
          const answer = name === "the deck list" ? jsonResponse(server.decks) : server.result();
          return new Promise<Response>((resolve) => held.set(name, () => resolve(answer)));
        });
        const user = userEvent.setup();
        await user.click(await screen.findByRole("button", { name: "Edit result" }));
        await waitFor(() => expect((screen.getByLabelText("Deck played (optional)") as HTMLSelectElement).value).toBe("deck-1"));
        expect(pickedScore()).toBe("2-0");

        // In another window the player saves 2-1 with no deck, then deletes Week One Tempo.
        server.result = () =>
          jsonResponse(
            matchResultEnvelope("pending", [
              resultSubmissionEnvelope("Close games.", {
                player_two_game_wins: 1,
                season_deck_id: null,
                season_deck_name: null,
                updated_at: "2026-06-07T21:00:00Z"
              })
            ])
          );
        server.decks = { decks: [] };
        isHolding = true;
        focusTab();
        await waitFor(() => expect(held.size).toBe(2));
        isHolding = false;

        act(() => {
          held.get(first)?.();
        });
        await settle();
        expect(currentUnsavedChanges()).toBeNull();
        act(() => {
          held.get(second)?.();
        });

        await waitFor(() => expect(pickedScore()).toBe("2-1"));
        expect((screen.getByLabelText("Deck played (optional)") as HTMLSelectElement).value).toBe("");
        expect(currentUnsavedChanges()).toBeNull();
        await user.type(screen.getByLabelText("Note (optional)"), " Rematch soon.");
        await user.click(screen.getByRole("button", { name: "Save changes" }));
        await confirmStep(user, "Save changes");

        expect(await screen.findByText("Result updated.")).toBeTruthy();
        expect(lastBody(fetchMock, "PATCH", "/matches/match-1/result")).toEqual({
          // The refreshed entry's version, since the editor started again from it.
          entry_version: "2026-06-07T21:00:00Z",
          note: "Close games. Rematch soon.",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          season_deck_id: null,
          winner_user_id: "user-1"
        });
      }
    );

    it.each([
      ["is slow", () => new Promise<Response>(() => undefined)],
      ["fails", unavailable]
    ])(
      "sends no deck from an Edit once a loaded list no longer has the entry's deck, when the first list %s",
      async (_, firstDeckList) => {
        const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
        let deckLoads = 0;
        const fetchMock = renderLiveMatch(server, (method, url) => {
          if (method === "PATCH") {
            return jsonResponse(
              matchResultEnvelope("pending", [
                resultSubmissionEnvelope("Close games. Fixed.", { season_deck_id: null, updated_at: "2026-06-07T22:00:00Z" })
              ])
            );
          }
          return url.includes("/decks/") && ++deckLoads === 1 ? firstDeckList() : undefined;
        });
        const user = userEvent.setup();
        await user.click(await screen.findByRole("button", { name: "Edit result" }));
        await user.type(screen.getByLabelText("Note (optional)"), " Fixed.");

        // Week One Tempo is deleted in another window; the list that loads on return no longer has it.
        server.decks = { decks: [] };
        focusTab();
        await waitFor(() => expect(deckLoads).toBe(2));

        const deckField = screen.getByLabelText("Deck played (optional)") as HTMLSelectElement;
        // The entry's deck shows as deleted, as for any entry whose deck is gone (#511), and is not sent.
        await waitFor(() => expect(deckField.selectedOptions[0]?.textContent).toBe("Week One Tempo (deleted)"));
        expect(deckField.value).toBe("");
        expect(pickedScore()).toBe("2-0");
        expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Close games. Fixed.");
        await user.click(screen.getByRole("button", { name: "Save changes" }));
        await confirmStep(user, "Save changes");

        expect(await screen.findByText("Result updated.")).toBeTruthy();
        expect(lastBody(fetchMock, "PATCH", "/matches/match-1/result")).toEqual({
          entry_version: ENTRY_VERSION,
          note: "Close games. Fixed.",
          player_one_game_wins: 2,
          player_two_game_wins: 0,
          season_deck_id: null,
          winner_user_id: "user-1"
        });
      }
    );

    it.each([
      ["still loading", () => new Promise<Response>(() => undefined)],
      ["failed", unavailable]
    ])("keeps an Edit's saved deck while the deck list has %s", async (_, deckList) => {
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
      const fetchMock = renderLiveMatch(server, (method, url) => {
        if (method === "PATCH") {
          return jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Close games. Fixed.")]));
        }
        return url.includes("/decks/") ? deckList() : undefined;
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      await settle();
      // The deck that will be sent shows under its saved name, with No deck still a choice.
      expect(deckOptionNames()).toEqual(["No deck", "Week One Tempo"]);
      expect(deckField().value).toBe("deck-1");
      await user.type(screen.getByLabelText("Note (optional)"), " Fixed.");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await confirmStep(user, "Save changes");

      expect(await screen.findByText("Result updated.")).toBeTruthy();
      expect(lastBody(fetchMock, "PATCH", "/matches/match-1/result")).toMatchObject({ season_deck_id: "deck-1" });
    });

    // In another window the player makes Week Two Aggro and moves their entry to it.
    function entryOnNewDeck(): Response {
      return jsonResponse(
        matchResultEnvelope("pending", [
          resultSubmissionEnvelope("Played on stream.", {
            season_deck_id: "deck-2",
            season_deck_name: "Week Two Aggro",
            updated_at: "2026-06-07T21:00:00Z"
          })
        ])
      );
    }

    function decksWithNewDeck(): unknown {
      const { decks } = seasonDecksEnvelope() as { decks: Record<string, unknown>[] };
      return { decks: [...decks, { ...decks[0], id: "deck-2", name: "Week Two Aggro", position: 2 }] };
    }

    function resultNote(): HTMLTextAreaElement {
      return screen.getByLabelText("Note (optional)") as HTMLTextAreaElement;
    }

    function deckField(): HTMLSelectElement {
      return screen.getByLabelText("Deck played (optional)") as HTMLSelectElement;
    }

    function deckOptionNames(): (string | null)[] {
      return Array.from(deckField().options, (option) => option.textContent);
    }

    it.each([
      ["has Week One Tempo", seasonDecksEnvelope],
      ["is empty", () => ({ decks: [] })]
    ])(
      "sends no deck when the player chooses No deck over an entry's deck the deck list doesn't have yet, when the first list %s",
      async (_, firstDecks) => {
        const entryWithoutDeck = () =>
          jsonResponse(
            matchResultEnvelope("pending", [
              resultSubmissionEnvelope("Close games.", { season_deck_id: null, season_deck_name: null })
            ])
          );
        const server = liveServer({ decks: firstDecks(), result: entryWithoutDeck });
        let deckLoads = 0;
        const fetchMock = renderLiveMatch(server, (method, url) => {
          if (method === "PATCH") {
            return entryWithoutDeck();
          }
          return url.includes("/decks/") && ++deckLoads === 2 ? new Promise<Response>(() => undefined) : undefined;
        });
        const user = userEvent.setup();
        await user.click(await screen.findByRole("button", { name: "Edit result" }));
        await waitFor(() => expect(deckLoads).toBe(1));
        await settle();

        server.result = entryOnNewDeck;
        focusTab();
        await waitFor(() => expect(resultNote().value).toBe("Played on stream."));
        expect(deckField().selectedOptions[0]?.textContent).toBe("Week Two Aggro");
        await user.selectOptions(deckField(), "No deck");
        expect(deckField().value).toBe("");
        await user.click(screen.getByRole("button", { name: "Save changes" }));
        await confirmStep(user, "Save changes");

        expect(await screen.findByText("Result updated.")).toBeTruthy();
        expect(lastBody(fetchMock, "PATCH", "/matches/match-1/result")).toMatchObject({
          note: "Played on stream.",
          season_deck_id: null
        });
      }
    );

    it.each([
      ["is slow", () => new Promise<Response>(() => undefined)],
      ["fails", unavailable]
    ])("keeps an entry's deck that is newer than the loaded deck list, when the list's refresh %s", async (_, refresh) => {
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
      let deckLoads = 0;
      const fetchMock = renderLiveMatch(server, (method, url) => {
        if (method === "PATCH") {
          return entryOnNewDeck();
        }
        return url.includes("/decks/") && ++deckLoads === 2 ? refresh() : undefined;
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();

      server.result = entryOnNewDeck;
      server.decks = decksWithNewDeck();
      focusTab();
      await waitFor(() => expect(resultNote().value).toBe("Played on stream."));
      await waitFor(() => expect(deckLoads).toBe(2));
      await settle();
      expect(screen.queryByRole("option", { name: /\(deleted\)/ })).toBeNull();
      // The deck that will be sent is the one shown, under its saved name.
      expect(deckField().value).toBe("deck-2");
      expect(deckField().selectedOptions[0]?.textContent).toBe("Week Two Aggro");
      await user.type(resultNote(), " Fixed.");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await confirmStep(user, "Save changes");

      expect(await screen.findByText("Result updated.")).toBeTruthy();
      expect(lastBody(fetchMock, "PATCH", "/matches/match-1/result")).toMatchObject({
        note: "Played on stream. Fixed.",
        season_deck_id: "deck-2"
      });
    });

    // A note-only Save of the entry on Week Two Aggro, opened while the deck list's refresh is held.
    async function openSaveWhileDeckListHeld(arrivingDecks: unknown) {
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
      let deckLoads = 0;
      let answerDecks: () => void = () => undefined;
      const fetchMock = renderLiveMatch(server, (method, url) => {
        if (method === "PATCH") {
          return entryOnNewDeck();
        }
        if (url.includes("/decks/") && ++deckLoads === 2) {
          return new Promise<Response>((resolve) => (answerDecks = () => resolve(jsonResponse(arrivingDecks))));
        }
        return undefined;
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();

      server.result = entryOnNewDeck;
      focusTab();
      await waitFor(() => expect(resultNote().value).toBe("Played on stream."));
      await user.type(resultNote(), " Fixed.");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await findStepDialog("Save changes");
      act(() => answerDecks());
      await settle();
      return { fetchMock, user };
    }

    it("keeps a Save step open and sends the entry's newer deck when the deck list listing it arrives meanwhile", async () => {
      const { fetchMock, user } = await openSaveWhileDeckListHeld(decksWithNewDeck());
      // Once the list has the deck, it shows once, from the list.
      expect(deckOptionNames()).toEqual(["No deck", "Week One Tempo", "Week Two Aggro"]);
      expect(deckField().value).toBe("deck-2");

      await confirmStep(user, "Save changes");

      expect(await screen.findByText("Result updated.")).toBeTruthy();
      expect(lastBody(fetchMock, "PATCH", "/matches/match-1/result")).toMatchObject({
        note: "Played on stream. Fixed.",
        season_deck_id: "deck-2"
      });
    });

    it("closes a Save step unrun when the deck list that arrives meanwhile no longer has the entry's deck", async () => {
      const { fetchMock } = await openSaveWhileDeckListHeld({ decks: [] });

      expect(
        await screen.findByText("The deck you chose is no longer available. Review your choice and try again.")
      ).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(patchCount(fetchMock)).toBe(0);
    });

    it("closes an open Save step unrun when another window changes the entry, and says so", async () => {
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
      const fetchMock = renderLiveMatch(server);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await findStepDialog("Save changes");

      // In another window the player changes only the note.
      server.result = () =>
        jsonResponse(
          matchResultEnvelope("pending", [
            resultSubmissionEnvelope("Changed elsewhere.", { updated_at: "2026-06-07T21:00:00Z" })
          ])
        );
      focusTab();

      expect(await screen.findByText("This result changed. Review its current status.")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Changed elsewhere.");
      expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "PATCH")).toBe(false);
    });

    function patchCount(fetchMock: ReturnType<typeof vi.fn>): number {
      return fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === "PATCH").length;
    }

    it.each([
      ["the refresh answers before the save fails", "refresh", "save"],
      ["the save fails before the refresh answers", "save", "refresh"]
    ] as const)(
      "closes a Save step whose run failed when another window changed the entry meanwhile, when %s",
      async (_, first, second) => {
        const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
        let isHoldingRefresh = false;
        const answers = { refresh: () => undefined as void, save: () => undefined as void };
        const fetchMock = renderLiveMatch(server, (method, url) => {
          if (method === "PATCH") {
            return new Promise<Response>((resolve) => (answers.save = () => resolve(unavailable())));
          }
          if (isHoldingRefresh && url.endsWith("/matches/match-1/result")) {
            const answer = server.result();
            return new Promise<Response>((resolve) => (answers.refresh = () => resolve(answer)));
          }
          return undefined;
        });
        const user = userEvent.setup();
        await user.click(await screen.findByRole("button", { name: "Edit result" }));
        await user.click(screen.getByRole("button", { name: "Save changes" }));
        await confirmStep(user, "Save changes");
        await waitFor(() => expect(patchCount(fetchMock)).toBe(1));

        // While the save is on its way, the player changes only the note in another window, and this page asks again.
        server.result = () =>
          jsonResponse(
            matchResultEnvelope("pending", [
              resultSubmissionEnvelope("Changed elsewhere.", { updated_at: "2026-06-07T21:00:00Z" })
            ])
          );
        const resultLoads = loadCount(fetchMock, "/matches/match-1/result");
        isHoldingRefresh = true;
        focusTab();
        await waitFor(() => expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(resultLoads + 1));
        isHoldingRefresh = false;
        act(() => answers[first]());
        await settle();
        act(() => answers[second]());
        await settle();

        expect(await screen.findByText("This result changed. Review its current status.")).toBeTruthy();
        expect(resultNote().value).toBe("Changed elsewhere.");
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(patchCount(fetchMock)).toBe(1);
      }
    );

    it("keeps a saved change when a refresh asked for before the save answers after it", async () => {
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
      let isHoldingRefresh = false;
      let answerRefresh: () => void = () => undefined;
      const fetchMock = renderLiveMatch(server, (method, url) => {
        if (method === "PATCH") {
          return jsonResponse(
            matchResultEnvelope("pending", [
              resultSubmissionEnvelope("Close games. Fixed.", { updated_at: "2026-06-07T22:00:00Z" })
            ])
          );
        }
        if (isHoldingRefresh && url.endsWith("/matches/match-1/result")) {
          const answer = server.result();
          return new Promise<Response>((resolve) => (answerRefresh = () => resolve(answer)));
        }
        return undefined;
      });
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await findStepDialog("Save changes");
      const resultLoads = loadCount(fetchMock, "/matches/match-1/result");
      isHoldingRefresh = true;
      focusTab();
      await waitFor(() => expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(resultLoads + 1));
      isHoldingRefresh = false;
      await confirmStep(user, "Save changes");
      expect(await screen.findByText("Result updated.")).toBeTruthy();

      // The refresh asked before the save answers now, with the entry as it was.
      act(() => answerRefresh());
      await settle();
      await user.click(screen.getByRole("button", { name: "Edit result" }));

      expect(resultNote().value).toBe("Close games. Fixed.");
    });

    it("keeps a Save step whose run failed open for a retry when the entry is unchanged, and the retry sends", async () => {
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
      let answerPatch: (response: Response) => void = () => undefined;
      const fetchMock = renderLiveMatch(server, (method) =>
        method === "PATCH" ? new Promise<Response>((resolve) => (answerPatch = resolve)) : undefined
      );
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      await confirmStep(user, "Save changes");
      await waitFor(() => expect(patchCount(fetchMock)).toBe(1));

      // A refresh while the save is on its way finds the entry as it was.
      const resultLoads = loadCount(fetchMock, "/matches/match-1/result");
      focusTab();
      await waitFor(() => expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(resultLoads + 1));
      await settle();
      act(() => answerPatch(unavailable()));
      expect(await findStepDialog("Save changes")).toBeTruthy();

      await confirmStep(user, "Save changes");
      await waitFor(() => expect(patchCount(fetchMock)).toBe(2));
      act(() => answerPatch(jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()]))));

      expect(await screen.findByText("Result updated.")).toBeTruthy();
      expect(screen.queryByText("This result changed. Review its current status.")).toBeNull();
    });

    it.each([
      ["Submit result", "Deck played (optional)", noResultResponse],
      ["Confirm result", "Deck you played (optional)", () => jsonResponse(matchResultEnvelope("pending", [memberEntry()]))]
    ])(
      "closes an open %s step unrun when its chosen deck is deleted in another window, and says so",
      async (step, deckLabel, result) => {
        const server = liveServer({ result });
        const fetchMock = renderLiveMatch(server);
        const user = userEvent.setup();
        expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();
        await user.selectOptions(screen.getByLabelText(deckLabel), "deck-1");
        if (step === "Submit result") {
          await user.click(screen.getByRole("radio", { name: /^Planeswalker/ }));
          await user.click(screen.getByRole("radio", { name: "2–0" }));
        }
        await user.click(screen.getByRole("button", { name: step }));
        await findStepDialog(step);

        server.decks = { decks: [] };
        focusTab();

        expect(
          await screen.findByText("The deck you chose is no longer available. Review your choice and try again.")
        ).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST")).toBe(false);
      }
    );

    it("keeps an Edit draft through a refresh", async () => {
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()])) });
      renderLiveMatch(server);
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "Edit result" }));
      await user.type(screen.getByLabelText("Note (optional)"), " Draft.");

      server.result = () =>
        jsonResponse(
          matchResultEnvelope("pending", [
            resultSubmissionEnvelope("Close games.", { player_two_game_wins: 1, updated_at: "2026-06-07T21:00:00Z" })
          ])
        );
      focusTab();
      await settle();

      expect((screen.getByLabelText("Note (optional)") as HTMLTextAreaElement).value).toBe("Close games. Draft.");
      expect(pickedScore()).toBe("2-0");
    });

    it("enters no deck once a refresh no longer lists the chosen deck, keeping the score and note", async () => {
      const server = liveServer();
      const fetchMock = renderLiveMatch(server, (method, url) =>
        method === "POST" && url.endsWith("/matches/match-1/result")
          ? jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Close one.", { player_two_game_wins: 1 })]))
          : undefined
      );
      const user = userEvent.setup();
      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();
      await user.selectOptions(screen.getByLabelText("Deck played (optional)"), "deck-1");
      await user.click(screen.getByRole("radio", { name: /^Planeswalker/ }));
      await user.click(screen.getByRole("radio", { name: "2–1" }));
      await user.type(screen.getByLabelText("Note (optional)"), "Close one.");

      // The player's only season deck is deleted in another window.
      server.decks = { decks: [] };
      focusTab();
      await waitFor(() => expect(screen.queryByRole("option", { name: "Week One Tempo" })).toBeNull());
      await user.click(screen.getByRole("button", { name: "Submit result" }));
      await confirmStep(user, "Submit result");

      expect(await screen.findByText("Result submitted.")).toBeTruthy();
      expect(lastBody(fetchMock, "POST", "/matches/match-1/result")).toMatchObject({
        note: "Close one.",
        player_one_game_wins: 2,
        player_two_game_wins: 1,
        season_deck_id: null
      });
    });

    it("confirms with no deck once a refresh no longer lists the chosen deck", async () => {
      const confirmation = resultSubmissionEnvelope(null, { id: "submission-3", kind: "confirm", season_deck_id: null });
      const server = liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [memberEntry()])) });
      const fetchMock = renderLiveMatch(server, (method, url) =>
        method === "POST" && url.endsWith("/result/confirm")
          ? jsonResponse(matchResultEnvelope("confirmed", [memberEntry(), confirmation]))
          : undefined
      );
      const user = userEvent.setup();
      expect(await screen.findByRole("option", { name: "Week One Tempo" })).toBeTruthy();
      await user.selectOptions(screen.getByLabelText("Deck you played (optional)"), "deck-1");

      server.decks = { decks: [] };
      focusTab();
      await waitFor(() => expect(screen.queryByRole("option", { name: "Week One Tempo" })).toBeNull());
      await user.click(screen.getByRole("button", { name: "Confirm result" }));
      await confirmStep(user, "Confirm result");

      expect(await screen.findByText("Result confirmed.")).toBeTruthy();
      expect(lastBody(fetchMock, "POST", "/result/confirm")).toEqual({ entry_version: ENTRY_VERSION, season_deck_id: null });
    });

    it("shows the match once a refresh loads it after the first load failed", async () => {
      let scheduleLoads = 0;
      renderLiveMatch(liveServer(), (_, url) => (url.includes("/schedule") && ++scheduleLoads === 1 ? unavailable() : undefined));
      expect(await screen.findByText("We couldn't load this match.")).toBeTruthy();

      focusTab();

      expect(await screen.findByRole("heading", { name: "Planeswalker vs Member" })).toBeTruthy();
      expect(screen.queryByText("We couldn't load this match.")).toBeNull();
    });

    it("drops the result's load warning once a refresh loads the result", async () => {
      const server = liveServer({ result: unavailable });
      renderLiveMatch(server);
      expect(await screen.findByText("We couldn't load this match result.")).toBeTruthy();

      server.result = () => jsonResponse(matchResultEnvelope("pending", [memberEntry()]));
      focusTab();

      expect(await findEntry("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(screen.queryByText("We couldn't load this match result.")).toBeNull();
    });

    it("keeps what is shown, with no error, when a refresh fails", async () => {
      let isDown = false;
      const fetchMock = renderLiveMatch(
        liveServer({ result: () => jsonResponse(matchResultEnvelope("pending", [memberEntry()])) }),
        (method, url) => (isDown && method === "GET" && (url.includes("/schedule") || url.endsWith("/result")) ? unavailable() : undefined)
      );
      expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();

      isDown = true;
      focusTab();
      await waitFor(() => expect(loadCount(fetchMock, "/matches/match-1/result")).toBe(2));
      await settle();

      expect(screen.getByRole("heading", { name: "Planeswalker vs Member" })).toBeTruthy();
      expect(entryShown("Member", "Planeswalker won 2–0")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Confirm result" })).toBeTruthy();
      expect(screen.queryByText(/We could not load/)).toBeNull();
    });

    it("opens result entry at an agreed time further away than setTimeout's longest wait", async () => {
      vi.useFakeTimers({ now: new Date("2026-06-07T19:00:00Z"), shouldAdvanceTime: true });
      renderLiveMatch(liveServer({ agreedAt: "2026-07-02T19:00:00Z" }));
      expect(await screen.findByText("Result entry opens at the match time")).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(25 * DAY_MS + 60_000);
      });

      expect(await screen.findByRole("button", { name: "Submit result" })).toBeTruthy();
    });

    function TimerProbe({ at, onReached }: { at: number; onReached: () => void }) {
      useTimerAt(at, onReached);
      return null;
    }

    it("waits 25 days for a moment in steps, and stops waiting when the page goes away", () => {
      vi.useFakeTimers({ now: new Date(WEEK_ONE_NOW) });
      const at = Date.now() + 25 * DAY_MS;
      const kept = vi.fn();
      const left = vi.fn();
      render(<TimerProbe at={at} onReached={kept} />);
      const leftPage = render(<TimerProbe at={at} onReached={left} />);

      // Past setTimeout's longest wait (about 24.8 days), the second step is armed.
      vi.advanceTimersByTime(25 * DAY_MS - 3_600_000);
      leftPage.unmount();
      vi.advanceTimersByTime(2 * DAY_MS);

      expect(kept).toHaveBeenCalledTimes(1);
      expect(left).not.toHaveBeenCalled();
    });
  });

  it.each([
    {
      name: "with season decks",
      decksResponse: () => jsonResponse(seasonDecksEnvelope()),
      deckOptions: ["No deck", "Week One Tempo"],
      warning: null
    },
    {
      name: "with no season decks",
      decksResponse: () => jsonResponse({ decks: [] }),
      deckOptions: ["No deck"],
      warning: null
    },
    {
      name: "when the season decks fail to load",
      decksResponse: () => jsonResponse({ code: "server_error" }, { status: 500 }),
      deckOptions: ["No deck"],
      warning: "We couldn't load your season decks. You can still submit without one."
    },
    {
      name: "when loading the season decks is refused",
      decksResponse: () => jsonResponse({ code: "forbidden" }, { status: 403 }),
      deckOptions: ["No deck"],
      warning: "We couldn't load your season decks. You can still submit without one."
    },
    {
      name: "when loading the season decks returns a server message",
      decksResponse: () =>
        jsonResponse({ error: { code: "season_not_found", message: "Season not found." } }, { status: 404 }),
      deckOptions: ["No deck"],
      warning: "We couldn't load your season decks. You can still submit without one."
    }
  ])("lets a participant submit a result without a deck $name", async ({ decksResponse, deckOptions, warning }) => {
    const decklessSubmission = {
      ...(resultSubmissionEnvelope() as object),
      season_deck_id: null,
      season_deck_name: null,
      has_deck: false
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "scheduled")))
      .mockResolvedValueOnce(jsonResponse(scheduleEnvelope()))
      .mockResolvedValueOnce(noResultResponse())
      .mockResolvedValueOnce(decksResponse())
      .mockResolvedValueOnce(jsonResponse(matchResultEnvelope("pending", [decklessSubmission]), { status: 201 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const deckSelect = (await screen.findByLabelText("Deck played (optional)")) as HTMLSelectElement;
    await waitFor(() => {
      expect(within(deckSelect).getAllByRole("option").map((option) => option.textContent)).toEqual(deckOptions);
    });
    expect(deckSelect.value).toBe("");
    expect(deckSelect.required).toBe(false);
    expect(screen.queryByText("Create a season deck before submitting a match result.")).toBeNull();
    if (warning) {
      expect(await screen.findByText(warning)).toBeTruthy();
    }
    await user.click(screen.getByRole("radio", { name: /^Planeswalker/ }));
    await user.click(screen.getByRole("radio", { name: "2–0" }));
    await user.click(screen.getByRole("button", { name: "Submit result" }));
    await confirmStep(user, "Submit result");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenLastCalledWith(
        "/api/v1/seasons/season-1/matches/match-1/result",
        expect.objectContaining({
          body: JSON.stringify({
            winner_user_id: "user-1",
            player_one_game_wins: 2,
            player_two_game_wins: 0,
            note: null,
            season_deck_id: null
          }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("Result submitted.")).toBeTruthy();
    // The entered result reaches the Decks card too; the entry itself carries no deck line (#490).
    expect(deckNote("Planeswalker")).toBe("No deck submitted");
    expect(deckNote("Member")).toBe("Not submitted yet");
    expect(ownEntryShown("Planeswalker won 2–0")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Result" })).queryByText("No deck submitted")).toBeNull();
  });

  // The router matches a trailing slash too, and so does the navbar's page title (#684).
  it.each([
    ["/season-invites", "#"],
    ["/season-invites/", "#"],
    ["/season-invites", "?"]
  ])(
    "lets invitees accept season invite links at %s%stoken=… without putting the token in backend URLs",
    async (invitePath, mark) => {
      const paths: string[] = [];
      const fetchMock = invitePageFetch([inviteLookupEnvelope()]);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt(`${invitePath}${mark}token=raw-token`, (path) => paths.push(path));

      const accept = await screen.findByRole("button", { name: "Accept invite" });
      // The navbar's "Season Invite" is the page's one h1 (#684).
      expect(headingProblems()).toEqual([]);
      await user.click(accept);
      await confirmStep(user, "Accept invite");

      await waitFor(() => {
        expect(paths.at(-1)).toBe(invitePath);
      });
      for (const answer of ["lookup", "accept"]) {
        expect(fetchMock).toHaveBeenCalledWith(
          `/api/v1/seasons/invites/${answer}`,
          expect.objectContaining({
            body: JSON.stringify({ token: "raw-token" }),
            method: "POST"
          })
        );
      }
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes("raw-token"))).toEqual([]);
      // The outcome stays on the page with its next step, in place of a toast and dead buttons (#754).
      expect(await screen.findByRole("heading", { name: "You're in" })).toBeTruthy();
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "You're in" }));
      expect(inviteCardText()).toBe("You joined Season 5.");
      expect(within(inviteCard()).getByRole("link", { name: "Open season" }).getAttribute("href")).toBe("/seasons/season-1");
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(screen.queryByText("Invite accepted.")).toBeNull();
      expect(headingProblems()).toEqual([]);
    }
  );

  // The invite page as the mockup draws it (#751, #749 frames 4 and 6).
  describe("the season invite card (#751)", () => {
    it("shows the season, who invited you, the expiry, the dates, the players and the packs before you answer", async () => {
      globalThis.fetch = invitePageFetch([inviteLookupEnvelope()]) as unknown as typeof fetch;

      renderAt("/season-invites#token=raw-token");

      const card = await screen.findByRole("region", { name: "Season 5" });
      expect(within(card).getByRole("heading", { level: 2, name: "Season 5" })).toBeTruthy();
      expect(within(card).getByRole("img", { name: "Season 5 season symbol" }).textContent).toBe("DSK");
      expect(within(card).getByText("Season invite")).toBeTruthy();
      const inviter = within(card).getByText(/^Riker invited you/);
      expect(shownText(inviter, DESKTOP_VIEWPORT)).toBe("Riker invited you · The invite expires Jun 6");
      expect(shownText(inviter, PHONE_VIEWPORT)).toBe("Riker invited you · Expires Jun 6");
      expect(inviteFacts(card)).toEqual([
        ["Regular season", "Jun 13 – Aug 15"],
        ["Playoffs", "Aug 16 – Aug 29"],
        ["Players", "7 of 10"],
        ["Starting packs", "6"]
      ]);
      expect(card.querySelector("p")?.textContent).toBe(
        "Accept to join Season 5. If you decline, the season's commissioners are told."
      );
      expect(within(card).getAllByRole("button").map((button) => button.textContent)).toEqual([
        "Accept invite",
        "Decline invite"
      ]);
      expect(headingProblems()).toEqual([]);
    });

    it("says which dates the season doesn't have yet, and draws its initials without a set", async () => {
      globalThis.fetch = invitePageFetch([
        inviteLookupEnvelope({
          season: {
            playoff_end_date: null,
            playoff_start_date: null,
            season_end_date: null,
            season_start_date: null,
            set_code: null
          }
        })
      ]) as unknown as typeof fetch;

      renderAt("/season-invites#token=raw-token");

      const card = await screen.findByRole("region", { name: "Season 5" });
      expect(within(card).getByRole("img", { name: "Season 5 season symbol" }).textContent).toBe("S5");
      expect(inviteFacts(card).slice(0, 2)).toEqual([
        ["Regular season", "Not set"],
        ["Playoffs", "Not set"]
      ]);
    });

    // A draft season, which can be joined, may have either date alone (AID-879).
    it.each([
      ["the regular season's end", { season_start_date: null }, "Ends Aug 15", "Aug 16 – Aug 29"],
      ["the playoffs' end", { playoff_start_date: null }, "Jun 13 – Aug 15", "Ends Aug 29"],
      ["both starts", { playoff_end_date: null, season_end_date: null }, "From Jun 13", "From Aug 16"]
    ])("shows the date a season has when it has only %s", async (_case, season, regularSeason, playoffs) => {
      globalThis.fetch = invitePageFetch([inviteLookupEnvelope({ season })]) as unknown as typeof fetch;

      renderAt("/season-invites#token=raw-token");

      expect(inviteFacts(await screen.findByRole("region", { name: "Season 5" })).slice(0, 2)).toEqual([
        ["Regular season", regularSeason],
        ["Playoffs", playoffs]
      ]);
    });

    it("keeps the card's outline, with nothing to press, while the invite loads", async () => {
      let answerLookup: ((response: Response) => void) | undefined;
      const baseFetch = invitePageFetch([]);
      globalThis.fetch = vi.fn((url: string) =>
        url.endsWith("/invites/lookup")
          ? new Promise<Response>((resolve) => {
              answerLookup = resolve;
            })
          : baseFetch(url)
      ) as unknown as typeof fetch;

      renderAt("/season-invites#token=raw-token");

      expect((await screen.findByText("Loading the invite…")).getAttribute("role")).toBe("status");
      const outline = document.querySelector<HTMLElement>(".psl-invite-card")!;
      expect(outline.getAttribute("aria-hidden")).toBe("true");
      expect(inviteFacts(outline).map(([label]) => label)).toEqual(["Regular season", "Playoffs", "Players", "Starting packs"]);
      expect(Array.from(outline.querySelectorAll("button"), (button) => button.disabled)).toEqual([true, true]);
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(headingProblems()).toEqual([]);

      await waitFor(() => expect(answerLookup).toBeDefined());
      answerLookup!(jsonResponse(inviteLookupEnvelope()));
      expect(await screen.findByRole("button", { name: "Accept invite" })).toBeTruthy();
      expect(screen.queryByText("Loading the invite…")).toBeNull();
    });

    it("points to the notifications when the page opens without a link, and asks the server nothing", async () => {
      const fetchMock = invitePageFetch([]);
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      renderAt("/season-invites");

      expect(await screen.findByRole("heading", { level: 2, name: "No invite link" })).toBeTruthy();
      expect(inviteCardText()).toBe(
        "Open the invite link from your email, or answer your invites in Profile › Notifications."
      );
      expect(inviteCard().querySelector(".psl-auth-result-icon.is-info .lucide-mail")).not.toBeNull();
      expectOpenNotifications();
      expectSharedResultCard();
      expect(callsTo(fetchMock, "/invites/lookup")).toBe(0);
      expect(headingProblems()).toEqual([]);
    });
  });

  describe("an invite that can't be answered (#754)", () => {
    it.each([
      ["an accepted invite", { status: "accepted" }, "Already answered", "You already accepted this invite.", "Open season"],
      ["a declined invite", { status: "declined" }, "Already answered", "You already declined this invite.", "Go to Home"],
      [
        "an expired invite",
        { status: "expired" },
        "Invite expired",
        "This invite expired on Jun 6. Ask Riker for a new one.",
        "Go to Home"
      ],
      // The one who cancelled it, a co-commissioner here, not the inviter (AID-784).
      [
        "a cancelled invite",
        { canceledBy: "Worf", status: "canceled" },
        "Invite cancelled",
        "Worf cancelled this invite.",
        "Go to Home"
      ],
      ["a cancelled invite with no canceller", { status: "canceled" }, "Invite cancelled", "This invite was cancelled.", "Go to Home"],
      [
        "a season whose joining closed",
        { season: { joining_open: false } },
        "Joining is closed",
        "Season participation is closed: Season 5 has started or its schedule is out.",
        "Go to Home"
      ],
      // Stored expired when its season stopped taking players (an archive, a finalize or a refused answer) while
      // its 7 days still ran: the season closing is why, not a date (#953). Past its 7 days in a season still
      // taking players, it says "expired on" (the expired case above).
      [
        "an invite that expired when its season's joining closed",
        { season: { joining_open: false }, status: "expired" },
        "Joining is closed",
        "Season participation is closed: Season 5 has started or its schedule is out.",
        "Go to Home"
      ],
      [
        "a full season",
        { season: { active_player_count: 10, is_full: true } },
        "Season full",
        "Season is full: 10 of 10 players.",
        "Go to Home"
      ]
    ])("says why for %s before anything is pressed", async (_case, lookup, title, message, nextStep) => {
      globalThis.fetch = invitePageFetch([inviteLookupEnvelope(lookup)]) as unknown as typeof fetch;

      renderAt("/season-invites#token=raw-token");

      expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
      expect(inviteCardText()).toBe(message);
      expect(within(inviteCard()).getByRole("link", { name: nextStep })).toBeTruthy();
      expectSharedResultCard();
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
      expect(headingProblems()).toEqual([]);
    });

    it("tells another account to sign out, with nothing about the invite", async () => {
      globalThis.fetch = invitePageFetch([{ invite: null }]) as unknown as typeof fetch;

      renderAt("/season-invites#token=raw-token");

      expect(await screen.findByRole("heading", { name: "Another account's invite" })).toBeTruthy();
      expect(inviteCardText()).toBe(
        "This invite was sent to a different PSL account. Sign out, then open the link again and log in with that account."
      );
      expect(within(inviteCard()).getByRole("button", { name: "Sign out" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
      expect(document.querySelector(".psl-invite-card")).toBeNull();
    });

    it.each([
      ["a token over the server's 512 characters, without asking the server", "x".repeat(513), null],
      [
        "a token the server refuses as a field",
        "raw-token",
        jsonResponse(
          {
            error: {
              code: "validation_error",
              message: "Check the highlighted fields and try again.",
              details: [{ loc: ["body", "token"], msg: "String should have at most 512 characters", type: "string_too_long" }]
            }
          },
          { status: 422 }
        )
      ]
    ])("says the link is incomplete for %s", async (_case, token, lookupRefusal) => {
      const fetchMock = invitePageFetch(lookupRefusal ? [lookupRefusal] : []);
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      renderAt(`/season-invites#token=${token}`);

      expect(await screen.findByRole("heading", { level: 2, name: "This link doesn't work" })).toBeTruthy();
      expect(inviteCardText()).toBe("This invite link is incomplete. Open it again from your email.");
      expect(inviteCard().querySelector(".psl-auth-result-icon.is-warn")).not.toBeNull();
      expectSharedResultCard();
      expectOpenNotifications();
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(screen.queryByText("Check the highlighted fields and try again.")).toBeNull();
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/invites/lookup"))).toBe(lookupRefusal !== null);
    });

    it("keeps Decline's outcome on the page with Go to Home", async () => {
      globalThis.fetch = invitePageFetch([inviteLookupEnvelope()]) as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/season-invites#token=raw-token");
      await user.click(await screen.findByRole("button", { name: "Decline invite" }));
      await confirmStep(user, "Decline invite");

      expect(await screen.findByRole("heading", { name: "Invite declined" })).toBeTruthy();
      expect(inviteCardText()).toBe("The season's commissioners were told.");
      expect(within(inviteCard()).getByRole("link", { name: "Go to Home" }).getAttribute("href")).toBe("/home");
      expect(screen.queryByText("Invite declined.")).toBeNull();
    });

    it("looks the invite up again when Accept is refused and shows why", async () => {
      globalThis.fetch = invitePageFetch(
        [inviteLookupEnvelope(), inviteLookupEnvelope({ season: { active_player_count: 10, is_full: true } })],
        { accept: () => jsonResponse({ error: { code: "season_capacity_full", message: "Season is full." } }, { status: 409 }) }
      ) as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/season-invites#token=raw-token");
      await user.click(await screen.findByRole("button", { name: "Accept invite" }));
      await confirmStep(user, "Accept invite");

      expect(await screen.findByRole("heading", { name: "Season full" })).toBeTruthy();
      // This refusal told them.
      expect(inviteCardText()).toBe("Season is full: 10 of 10 players. The season's commissioners are told you tried to join.");
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    // The card under the step shows the invite as the lookup after the refusal found it.
    it.each(["accept", "decline"] as const)(
      "keeps the server's refusal in the confirm step when a refused %s leaves the invite open, on the refreshed card",
      async (answer) => {
        const fetchMock = invitePageFetch(
          [inviteLookupEnvelope(), inviteLookupEnvelope({ season: { active_player_count: 8 } })],
          {
            [answer]: () =>
              jsonResponse({ error: { code: "invalid_or_expired_invite", message: "Invalid or expired invite." } }, { status: 400 })
          }
        );
        globalThis.fetch = fetchMock as unknown as typeof fetch;
        const user = userEvent.setup();
        const label = answer === "accept" ? "Accept invite" : "Decline invite";

        renderAt("/season-invites#token=raw-token");
        await user.click(await screen.findByRole("button", { name: label }));
        await confirmStep(user, label);

        const dialog = await findStepDialog(label);
        expect((await within(dialog).findByRole("alert")).textContent).toBe("Invalid or expired invite.");
        await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        expect(inviteFacts(screen.getByRole("region", { name: "Season 5" }))).toContainEqual(["Players", "8 of 10"]);
        expect(screen.getByRole("button", { name: label })).toBeTruthy();
        // Nothing is sent again by itself.
        expect(callsTo(fetchMock, `/invites/${answer}`)).toBe(1);
        expect(callsTo(fetchMock, "/invites/lookup")).toBe(2);
      }
    );

    it.each(["from the refreshed card", "in the open step"])(
      "names the season as it is now when a second Accept, %s, joins it",
      async (where) => {
        const refusals = [
          jsonResponse({ error: { code: "invalid_or_expired_invite", message: "Invalid or expired invite." } }, { status: 400 })
        ];
        const fetchMock = invitePageFetch(
          [inviteLookupEnvelope(), inviteLookupEnvelope({ season: { name: "Season 5 · Duskmourn" } })],
          { accept: () => refusals.pop() ?? jsonResponse(inviteEnvelope("accepted")) }
        );
        globalThis.fetch = fetchMock as unknown as typeof fetch;
        const user = userEvent.setup();

        renderAt("/season-invites#token=raw-token");
        await user.click(await screen.findByRole("button", { name: "Accept invite" }));
        await confirmStep(user, "Accept invite");
        const dialog = await findStepDialog("Accept invite");
        await within(dialog).findByRole("alert");
        if (where === "from the refreshed card") {
          await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
          await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
          await user.click(screen.getByRole("button", { name: "Accept invite" }));
        }
        await confirmStep(user, "Accept invite");

        expect(await screen.findByRole("heading", { name: "You're in" })).toBeTruthy();
        expect(inviteCardText()).toBe("You joined Season 5 · Duskmourn.");
        expect(callsTo(fetchMock, "/invites/accept")).toBe(2);
      }
    );

    // A recheck that can't show the invite never leaves the old answers live (#843).
    it.each(["accept", "decline"] as const)(
      "shows a dead link's message, with no answers, when the recheck after a refused %s finds no invite",
      async (answer) => {
        // The commissioner cancelled the upcoming season, which deleted the invite.
        const deadLink = () =>
          jsonResponse({ error: { code: "invalid_or_expired_invite", message: "Invalid or expired invite." } }, { status: 400 });
        const fetchMock = invitePageFetch([inviteLookupEnvelope(), deadLink()], { [answer]: deadLink });
        globalThis.fetch = fetchMock as unknown as typeof fetch;
        const user = userEvent.setup();
        const label = answer === "accept" ? "Accept invite" : "Decline invite";

        renderAt("/season-invites#token=raw-token");
        await user.click(await screen.findByRole("button", { name: label }));
        await confirmStep(user, label);

        expect(await screen.findByRole("heading", { level: 2, name: "This link doesn't work" })).toBeTruthy();
        expect(inviteCardText()).toBe("Invalid or expired invite.");
        expectOpenNotifications();
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
        expect(callsTo(fetchMock, `/invites/${answer}`)).toBe(1);
      }
    );

    it("offers Try again, which only looks the invite up, when the recheck after a refusal fails", async () => {
      const fetchMock = invitePageFetch(
        [
          inviteLookupEnvelope(),
          jsonResponse({ error: { code: "internal_error", message: "Something went wrong." } }, { status: 500 }),
          inviteLookupEnvelope()
        ],
        { accept: () => jsonResponse({ error: { code: "season_capacity_full", message: "Season is full." } }, { status: 409 }) }
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/season-invites#token=raw-token");
      await user.click(await screen.findByRole("button", { name: "Accept invite" }));
      await confirmStep(user, "Accept invite");

      const tryAgain = await screen.findByRole("button", { name: "Try again" });
      expect(tryAgain.closest('[role="alert"]')?.textContent).toContain("We could not load this invite.");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      await user.click(tryAgain);

      // Back only once a fresh lookup says the invite can be answered.
      expect(await screen.findByRole("button", { name: "Accept invite" })).toBeTruthy();
      expect(callsTo(fetchMock, "/invites/lookup")).toBe(3);
      expect(callsTo(fetchMock, "/invites/accept")).toBe(1);
    });

    it("reloads the menu's season when an Accept whose answer was lost turns out accepted", async () => {
      const fetchMock = invitePageFetch([inviteLookupEnvelope(), inviteLookupEnvelope({ status: "accepted" })], {
        accept: () => jsonResponse({ error: { code: "internal_error", message: "Something went wrong." } }, { status: 500 })
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/season-invites#token=raw-token");
      await user.click(await screen.findByRole("button", { name: "Accept invite" }));
      // The shell's menu profile load (tests/setup.ts mocks it).
      const profileLoads = vi.mocked(loadSignInProfile).mock.calls.length;
      await confirmStep(user, "Accept invite");

      expect(await screen.findByRole("heading", { name: "Already answered" })).toBeTruthy();
      expect(inviteCardText()).toBe("You already accepted this invite.");
      await waitFor(() => expect(vi.mocked(loadSignInProfile).mock.calls.length).toBe(profileLoads + 1));
    });

    // The lost Accept is carried through each Try again until a lookup answers (AID-790).
    it("reloads the menu's season once when Try again after a lost Accept finds it accepted", async () => {
      const serverError = () =>
        jsonResponse({ error: { code: "internal_error", message: "Something went wrong." } }, { status: 500 });
      const fetchMock = invitePageFetch(
        [inviteLookupEnvelope(), serverError(), serverError(), inviteLookupEnvelope({ status: "accepted" })],
        { accept: serverError }
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/season-invites#token=raw-token");
      await user.click(await screen.findByRole("button", { name: "Accept invite" }));
      const profileLoads = vi.mocked(loadSignInProfile).mock.calls.length;
      await confirmStep(user, "Accept invite");
      // The failed recheck, then the failed first Try again: each one's own prompt, with no refresh yet.
      for (const lookups of [2, 3]) {
        await waitFor(() => expect(callsTo(fetchMock, "/invites/lookup")).toBe(lookups));
        const tryAgain = await screen.findByRole("button", { name: "Try again" });
        expect(vi.mocked(loadSignInProfile).mock.calls.length).toBe(profileLoads);
        await user.click(tryAgain);
      }

      expect(await screen.findByRole("heading", { name: "Already answered" })).toBeTruthy();
      expect(inviteCardText()).toBe("You already accepted this invite.");
      await waitFor(() => expect(vi.mocked(loadSignInProfile).mock.calls.length).toBe(profileLoads + 1));
      expect(callsTo(fetchMock, "/invites/lookup")).toBe(4);
      expect(callsTo(fetchMock, "/invites/accept")).toBe(1);
    });

    it("leaves the menu alone when Try again finds an invite accepted with no Accept on this page", async () => {
      const fetchMock = invitePageFetch([
        jsonResponse({ error: { code: "internal_error", message: "Something went wrong." } }, { status: 500 }),
        inviteLookupEnvelope({ status: "accepted" })
      ]);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/season-invites#token=raw-token");
      const tryAgain = await screen.findByRole("button", { name: "Try again" });
      const profileLoads = vi.mocked(loadSignInProfile).mock.calls.length;
      await user.click(tryAgain);

      expect(await screen.findByRole("heading", { name: "Already answered" })).toBeTruthy();
      expect(vi.mocked(loadSignInProfile).mock.calls.length).toBe(profileLoads);
    });
  });
});

function callsTo(fetchMock: ReturnType<typeof vi.fn>, path: string): number {
  return fetchMock.mock.calls.filter(([url]) => String(url).endsWith(path)).length;
}

// The invite page's requests by URL: each lookup answers with the next of lookups (the last one repeats); accept and
// decline answer as given, or succeed (#754).
function invitePageFetch(
  lookups: unknown[],
  answers: Partial<Record<"accept" | "decline", () => Response>> = {}
) {
  return vi.fn(async (url: string) => {
    if (url.endsWith("/auth/me")) {
      return verifiedUserResponse();
    }
    if (url.endsWith("/seasons/invites/lookup")) {
      const next = lookups.length > 1 ? lookups.shift() : lookups[0];
      return next instanceof Response ? next : jsonResponse(next);
    }
    for (const answer of ["accept", "decline"] as const) {
      if (url.endsWith(`/seasons/invites/${answer}`)) {
        return answers[answer]?.() ?? jsonResponse(inviteEnvelope(answer === "accept" ? "accepted" : "declined"));
      }
    }
    return jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
  });
}

function inviteLookupEnvelope({
  canceledBy = null,
  season,
  status = "pending"
}: { canceledBy?: string | null; season?: Record<string, unknown>; status?: string } = {}): unknown {
  return {
    invite: {
      status,
      expires_at: "2026-06-06T16:00:00Z",
      invited_by_display_name: "Riker",
      canceled_by_display_name: canceledBy,
      season: {
        id: "season-1",
        name: "Season 5",
        set_code: "dsk",
        season_start_date: "2026-06-13",
        season_end_date: "2026-08-15",
        playoff_start_date: "2026-08-16",
        playoff_end_date: "2026-08-29",
        active_player_count: 7,
        participant_limit: 10,
        initial_pack_count: 6,
        joining_open: true,
        is_full: false,
        ...season
      }
    }
  };
}

function inviteFacts(card: HTMLElement): Array<Array<string | null | undefined>> {
  return Array.from(card.querySelectorAll("dl > div"), (fact) => [
    fact.querySelector("dt")?.textContent,
    fact.querySelector("dd")?.textContent
  ]);
}

function inviteCard(): HTMLElement {
  return document.querySelector<HTMLElement>(".psl-auth-card")!;
}

function expectOpenNotifications(): void {
  expect(within(inviteCard()).getByRole("link", { name: "Open notifications" }).getAttribute("href")).toBe(
    "/profile?tab=notifications"
  );
}

// An outcome is the sign-in pages' result card, in their size and place: the invite card's own don't reach it (AID-877).
function expectSharedResultCard(): void {
  const card = inviteCard();
  const page = card.parentElement!;
  expect(page.className).toBe("psl-auth-page");
  expect(page.parentElement?.matches(".psl-main > .container")).toBe(true);
  expect(browserCascadedValue(page, "padding")).toBe("1.75rem 0");
  expect(browserCascadedValue(page, "justify-content")).toBe("center");
  expect(browserCascadedValue(card, "max-width")).toBe("26.25rem");
  expect(browserCascadedValue(card.querySelector("h2")!, "font-size")).toBe("1.5rem");
  expect(card.querySelector(":scope > .button")?.classList.contains("psl-button-wide")).toBe(true);
}

function inviteCardText(): string | null {
  return inviteCard().querySelector("p")!.textContent;
}

describe("season page player card pool pop-up", () => {
  type PoolCard = {
    finish: string;
    included?: boolean;
    name: string;
    quantity: number;
    rarity: string;
    set?: Record<string, unknown>;
    typeLine?: string;
  };

  const memberPool: PoolCard[] = Array.from({ length: 30 }, (_, index) => ({
    finish: index === 0 ? "foil" : "nonfoil",
    name: `Pool Card ${String(index + 1).padStart(2, "0")}`,
    quantity: index === 0 ? 3 : 2,
    rarity: index < 3 ? "rare" : "common"
  }));
  // 3 + 29 * 2 copies.
  const memberPoolTotal = "61 cards";

  function playerPoolEnvelope(ownerId: string, ownerName: string, cards: PoolCard[]): unknown {
    const envelope = cardPoolEnvelope(ownerId, ownerName) as {
      pool: Record<string, unknown> & { items: Array<Record<string, unknown>> };
    };
    const [template] = envelope.pool.items;
    return {
      pool: {
        ...envelope.pool,
        items: cards.map((card, index) => ({
          ...template,
          card: {
            ...(template.card as Record<string, unknown>),
            collector_number: String(index + 1),
            id: `card-${index + 1}`,
            name: card.name,
            rarity: card.rarity,
            ...(card.set ? { set: card.set } : {}),
            ...(card.typeLine ? { type_line: card.typeLine } : {})
          },
          finish: card.finish,
          id: `entry-${ownerId}-${index + 1}`,
          ...(card.included ? { included_basic_land: true } : {}),
          quantity: card.quantity
        }))
      }
    };
  }

  // Week 1: the signed-in Planeswalker plays Member, and Draft Fan has a bye (listed before the match).
  // Week 2: only Member's bye. Week 3: nothing scheduled.
  function byeWeekScheduleEnvelope(): unknown {
    const envelope = scheduleEnvelope() as {
      schedule: Record<string, unknown> & { matches: unknown[]; rounds: unknown[] };
    };
    return {
      schedule: {
        ...envelope.schedule,
        rounds: [
          ...envelope.schedule.rounds,
          { id: "round-2", round_number: 2, label: "Week 2", round_start_date: "2026-06-13" },
          { id: "round-3", round_number: 3, label: "Week 3", round_start_date: "2026-06-20" }
        ],
        matches: [
          byeMatchFixture(),
          ...envelope.schedule.matches,
          {
            ...byeMatchFixture("match-bye-2", { id: "user-2", username: "member", display_name: "Member" }),
            round_number: 2,
            round_label: "Week 2",
            round_start_date: "2026-06-13"
          }
        ]
      }
    };
  }

  // Draft Fan, with the Week 1 bye, is on the League Table like every player.
  function byeWeekStandingsEnvelope(): unknown {
    const envelope = standingsEnvelope() as { standings: unknown[] };
    return {
      standings: [
        ...envelope.standings,
        {
          rank: 3,
          member: { id: "user-3", username: "draft-fan", display_name: "Draft Fan" },
          match_record: "0-0",
          game_wins: 0,
          total_points: 0,
          power_ranking: "-"
        }
      ]
    };
  }

  function defaultPool(ownerId: string): Promise<Response> {
    return Promise.resolve(
      jsonResponse(
        ownerId === "user-2" ? playerPoolEnvelope("user-2", "Member", memberPool) : cardPoolEnvelope(ownerId)
      )
    );
  }

  function renderSeasonPage(
    poolFor: (ownerId: string, url: string) => Promise<Response> = defaultPool,
    onPathChange?: PathChangeHandler,
    season: unknown = seasonEnvelope("member", "scheduled"),
    path = "/seasons/season-1"
  ) {
    const responseFor = (url: string): unknown => {
      if (url.includes("/card-pool/breakdown")) {
        return poolBreakdownEnvelope({ "user-1": 3, "user-2": 61, "user-3": 3 });
      }
      if (url.includes("/standings")) {
        return byeWeekStandingsEnvelope();
      }
      if (url.includes("/schedule")) {
        return byeWeekScheduleEnvelope();
      }
      if (url.includes("/playoffs")) {
        return playoffBracketEnvelope("published");
      }
      if (url.endsWith("/seasons/season-1")) {
        return season;
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) => {
        const poolOwner = /\/card-pools\/(user-\d)/.exec(url)?.[1];
        return poolOwner ? poolFor(poolOwner, url) : Promise.resolve().then(() => jsonResponse(responseFor(url)));
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    renderAt(path, onPathChange);
    return fetchMock;
  }

  async function openMemberPool(user: ReturnType<typeof userEvent.setup>) {
    const standings = await screen.findByRole("table", { name: "Current standings" });
    const nameButton = within(standings).getByRole("button", { name: "View Member's card pool" });
    await user.click(nameButton);
    const dialog = await screen.findByRole("dialog", { name: "Member's card pool, Week 1" });
    return { dialog, nameButton };
  }

  it("opens another player's card pool from the standings, the weekly matches and the pool breakdown", async () => {
    const user = userEvent.setup();
    const fetchMock = renderSeasonPage();
    const standings = await screen.findByRole("table", { name: "Current standings" });

    // The signed-in player's own name stays plain text.
    expect(screen.queryByRole("button", { name: "View Planeswalker's card pool" })).toBeNull();
    expect(within(standings).getByText("Planeswalker")).toBeTruthy();

    async function openAndCloseMemberPool(surface: HTMLElement) {
      const nameButton = within(surface).getByRole("button", { name: "View Member's card pool" });
      expect(nameButton.textContent).toBe("Member");
      await user.click(nameButton);

      const dialog = await screen.findByRole("dialog", { name: "Member's card pool, Week 1" });
      expect(await within(dialog).findByText(memberPoolTotal)).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(nameButton);
    }

    await openAndCloseMemberPool(standings);
    await openAndCloseMemberPool(screen.getByRole("article", { name: "Match 1: Planeswalker vs Member" }));
    const players = await showCardPools();
    const poolBreakdown = within(players).getByRole("table", { name: "Pool rarity breakdown" });
    expect(within(poolBreakdown).getByText("Planeswalker")).toBeTruthy();
    await openAndCloseMemberPool(poolBreakdown);

    // Draft Fan, on the League Table, is in the pool breakdown too.
    await user.click(within(poolBreakdown).getByRole("button", { name: "View Draft Fan's card pool" }));
    expect(await screen.findByRole("dialog", { name: "Draft Fan's card pool, Week 1" })).toBeTruthy();

    // Each opening loads the pool afresh; the pool breakdown loads no whole pool.
    const poolRequests = (ownerId: string) =>
      fetchMock.mock.calls.filter(([url]) => (url as string).includes(`/card-pools/${ownerId}?`));
    await waitFor(() => expect(poolRequests("user-3")).toHaveLength(1));
    expect(poolRequests("user-2")).toHaveLength(3);
  });

  it("opens a player's pool as of the week each table shows, and a newly picked week's pool", async () => {
    const user = userEvent.setup();
    const fetchMock = renderSeasonPage();
    await screen.findByRole("table", { name: "Current standings" });
    const players = screen.getByRole("region", { name: "Players" });
    const memberPoolWeeks = () =>
      fetchMock.mock.calls
        .map(([url]) => url as string)
        .filter((url) => url.includes("/card-pools/user-2?"))
        .map((url) => new URL(url, "http://localhost").searchParams.get("week"));

    async function openMemberPoolFrom(surface: HTMLElement, week: number) {
      await user.click(await within(surface).findByRole("button", { name: "View Member's card pool" }));
      const dialog = await screen.findByRole("dialog", { name: `Member's card pool, Week ${week}` });
      expect(within(dialog).getByRole("heading", { name: `Member's card pool, Week ${week}` })).toBeTruthy();
      expect(await within(dialog).findByText(memberPoolTotal)).toBeTruthy();
      await user.click(within(dialog).getByRole("button", { name: "Close" }));
    }
    const showStandings = () => user.click(within(players).getByRole("button", { name: "Standings" }));

    // The page opens on the current week, Week 1.
    await openMemberPoolFrom(players, 1);
    await openMemberPoolFrom(screen.getByRole("region", { name: "Week 1 matches" }), 1);
    await showCardPools();
    await openMemberPoolFrom(players, 1);
    expect(memberPoolWeeks()).toEqual(["1", "1", "1"]);

    // The one week picker moves every table: Week 2's pools, standings and Member's bye.
    await user.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-2");
    await openMemberPoolFrom(players, 2);
    await showStandings();
    await openMemberPoolFrom(players, 2);
    await openMemberPoolFrom(screen.getByRole("region", { name: "Week 2 matches" }), 2);
    await user.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-3");
    await openMemberPoolFrom(players, 3);
    expect(memberPoolWeeks()).toEqual(["1", "1", "1", "2", "2", "2", "3"]);
  });

  it("opens another player's card pool in its own window, or in-page when the window is blocked or the screen narrow", async () => {
    const user = userEvent.setup();
    const opened = { focus: vi.fn() } as unknown as Window;
    vi.mocked(window.open).mockReturnValue(opened);
    renderSeasonPage();
    const standings = await screen.findByRole("table", { name: "Current standings" });
    const nameButton = within(standings).getByRole("button", { name: "View Member's card pool" });

    await user.click(nameButton);
    // The window shows the pool as of the table's week (#655).
    expect(window.open).toHaveBeenCalledWith(
      // The window names the player as this page does (#755).
      "/window/seasons/season-1/pools/user-2?player=Member&week=1",
      "psl-pool",
      "popup,width=1200,height=850"
    );
    expect(opened.focus).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    vi.mocked(window.open).mockReturnValue(null);
    await user.click(nameButton);
    const blockedDialog = await screen.findByRole("dialog", { name: "Member's card pool, Week 1" });
    expect(within(blockedDialog).getByText("Your browser blocked the window, so it's shown here.")).toBeTruthy();
    await user.click(within(blockedDialog).getByRole("button", { name: "Close" }));

    vi.stubGlobal("innerWidth", 600);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    vi.mocked(window.open).mockClear();
    await user.click(nameButton);
    const narrowDialog = await screen.findByRole("dialog", { name: "Member's card pool, Week 1" });
    expect(within(narrowDialog).queryByText(/blocked the window/)).toBeNull();
    expect(window.open).not.toHaveBeenCalled();
  });

  it("opens a pool card in the in-page pop-up with its details only, never in a window (#328, #523)", async () => {
    const user = userEvent.setup();
    renderSeasonPage();
    const { dialog } = await openMemberPool(user);
    const cardButton = await within(dialog).findByRole("button", { name: "View details for Pool Card 01" });
    // The browser would open a window now; the card still opens in-page.
    vi.mocked(window.open).mockClear().mockReturnValue({ focus: vi.fn() } as unknown as Window);

    await user.click(cardButton);

    expect(window.open).not.toHaveBeenCalled();
    // Another player's card: its details only (#328).
    const cardDialog = screen.getByRole("dialog", { name: "Pool Card 01 details" });
    expect(within(cardDialog).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(cardDialog).queryByText(/You own/)).toBeNull();
    expect(within(cardDialog).queryByText(/blocked the window/)).toBeNull();
  });

  it("styles a player's name button like the name, with the link style on hover and focus", () => {
    const css = readFileSync("src/styles/app.css", "utf8");
    const nameRule = css.match(/^\.psl-season-player-name-button \{[^}]+\}/m)?.[0] ?? "";
    const linkRule =
      css.match(/\.psl-season-player-name-button:hover,\s*\.psl-season-player-name-button:focus-visible \{[^}]+\}/)?.[0] ??
      "";
    const modalRule = css.match(/\.psl-season-player-pool-modal \{[^}]+\}/)?.[0] ?? "";

    expect(nameRule).toContain("border: 0");
    expect(nameRule).toContain("background: transparent");
    expect(nameRule).toContain("color: inherit");
    expect(nameRule).toContain("font: inherit");
    expect(linkRule).toContain("color: var(--psl-blue)");
    expect(linkRule).toContain("text-decoration: underline");
    expect(modalRule).toContain("width: min(72rem, calc(100vw - 2rem))");
  });

  it("keeps the Match details link opening the match page", async () => {
    const user = userEvent.setup();
    const paths: string[] = [];
    renderSeasonPage(defaultPool, (path) => paths.push(path));

    const match = await screen.findByRole("article", { name: "Match 1: Planeswalker vs Member" });
    await user.click(within(match).getByRole("link", { name: "Match details for Planeswalker vs Member" }));

    await waitFor(() => expect(paths.at(-1)).toBe("/seasons/season-1/matches/match-1"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the week's bye after its matches, unnumbered and unseated, with the name opening the pool", async () => {
    const user = userEvent.setup();
    renderSeasonPage();

    const board = await screen.findByLabelText("Week 1 pairings");
    const match = within(board).getByRole("article", { name: "Match 1: Planeswalker vs Member" });
    const bye = within(board).getByRole("article", { name: "Bye: Draft Fan" });
    expect(within(board).getAllByRole("article")).toEqual([match, bye]);
    expect(within(match).getByText("Main Table")).toBeTruthy();

    expect(bye.querySelector(".psl-season-seat")?.textContent).toBe("BYEBye");
    expect(within(bye).getByText("Bye", { selector: ".is-sr-only" })).toBeTruthy();
    expect(bye.querySelector(".psl-season-match-result")?.textContent).toBe("Bye");
    expect(within(bye).getByText("No opponent seated")).toBeTruthy();
    expect(within(bye).getByText("has a bye")).toBeTruthy();
    expect(within(bye).queryByRole("link")).toBeNull();

    await user.click(within(bye).getByRole("button", { name: "View Draft Fan's card pool" }));
    expect(await screen.findByRole("dialog", { name: "Draft Fan's card pool, Week 1" })).toBeTruthy();
  });

  it("shows a week's lone bye, and the empty message only for a week with neither matches nor a bye", async () => {
    const user = userEvent.setup();
    renderSeasonPage();

    const matchRegion = await screen.findByRole("region", { name: /^Week \d+ matches$/ });
    const weekPicker = screen.getByRole("combobox", { name: "Week" });

    await user.selectOptions(weekPicker, "round-2");
    const board = within(matchRegion).getByLabelText("Week 2 pairings");
    expect(within(board).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual([
      "Bye: Member"
    ]);
    expect(within(matchRegion).queryByText("No matches are scheduled for this week.")).toBeNull();

    await user.selectOptions(weekPicker, "round-3");
    expect(within(matchRegion).getByText("No matches are scheduled for this week.")).toBeTruthy();
    expect(within(matchRegion).queryByRole("article")).toBeNull();
  });

  it("shows the player's whole pool read-only with each card's quantity and finish", async () => {
    const user = userEvent.setup();
    const fetchMock = renderSeasonPage();

    const { dialog } = await openMemberPool(user);

    expect(within(dialog).getByRole("heading", { name: "Member's card pool, Week 1" })).toBeTruthy();
    expect(await within(dialog).findByText(memberPoolTotal)).toBeTruthy();
    expect(within(dialog).getByText("1-30 out of 30 cards")).toBeTruthy();
    const firstCard = within(dialog).getByRole("article", { name: "Pool Card 01" });
    expect(within(firstCard).getByText("×3")).toBeTruthy();
    expect(within(firstCard).getByText("Foil")).toBeTruthy();
    const secondCard = within(dialog).getByRole("article", { name: "Pool Card 02" });
    expect(within(secondCard).getByText("×2")).toBeTruthy();
    expect(within(secondCard).getByText("Nonfoil")).toBeTruthy();

    // Read-only: no selection, drag, quantity, import or delete controls. The one checkbox is Hide lands (#469).
    const readOnlyChecks = () => {
      expect(within(dialog).getAllByRole("checkbox")).toEqual([
        within(dialog).getByRole("checkbox", { name: "Hide lands" })
      ]);
      expect(
        within(dialog).queryByRole("button", { name: /^(Delete|Bulk Delete|Add one|Remove one|Import|Save|Select)/ })
      ).toBeNull();
      expect(within(dialog).queryByRole("spinbutton")).toBeNull();
      expect(dialog.querySelector("[draggable='true']")).toBeNull();
    };
    readOnlyChecks();

    await user.click(within(dialog).getByRole("button", { name: "Table view" }));
    const table = within(dialog).getByRole("table", { name: "Member's cards" });
    const firstRow = within(table).getByRole("row", { name: /Pool Card 01/ });
    expect(within(firstRow).getByText("Foil")).toBeTruthy();
    expect(within(firstRow).getByText("3")).toBeTruthy();
    expect(within(dialog).queryByRole("article")).toBeNull();
    readOnlyChecks();

    await user.click(within(dialog).getByRole("button", { name: "Grid view" }));
    expect(within(dialog).getByRole("article", { name: "Pool Card 01" })).toBeTruthy();

    // Nothing writes to the pool.
    expect(fetchMock.mock.calls.every(([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === "GET")).toBe(
      true
    );
  });

  // The pool breakdown's counts leave the included copy out on the server (#424).
  it("tags the basic land copy every pool includes and leaves it out of the pop-up's count", async () => {
    const user = userEvent.setup();
    const plains = [
      { finish: "nonfoil", name: "Plains", quantity: 2, rarity: "common" },
      { finish: "nonfoil", name: "Plains", quantity: 1, rarity: "common" }
    ];
    renderSeasonPage((ownerId) => {
      if (ownerId !== "user-2") {
        return defaultPool(ownerId);
      }
      const envelope = playerPoolEnvelope("user-2", "Member", plains) as {
        pool: { items: Array<Record<string, unknown>> };
      };
      envelope.pool.items[1] = { ...envelope.pool.items[1], included_basic_land: true };
      return Promise.resolve(jsonResponse(envelope));
    });

    const { dialog } = await openMemberPool(user);
    expect(await within(dialog).findByText("2 cards")).toBeTruthy();
    const [stored, included] = within(dialog).getAllByRole("article", { name: "Plains" });
    expect(within(stored).queryByText("Included")).toBeNull();
    expect(within(included).getByText("Included")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Table view" }));
    const rows = within(within(dialog).getByRole("table", { name: "Member's cards" })).getAllByRole("row", {
      name: /Plains/
    });
    expect(rows.map((row) => within(row).queryByText("Included") !== null)).toEqual([false, true]);
  });

  it("names the set the included basic lands fall back to in the season rules", async () => {
    const user = userEvent.setup();
    const { season } = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
    renderSeasonPage(defaultPool, undefined, {
      season: { ...season, included_basic_land_fallback_set: { code: "m21", name: "Core Set 2021" } }
    });

    await user.click(await screen.findByRole("button", { name: "Season rules" }));

    expect(within(screen.getByRole("dialog")).getByText("Basic lands from Core Set 2021 (M21)")).toBeTruthy();
  });

  function seasonWithRules(rules: Record<string, unknown>): unknown {
    const { season } = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
    return { season: { ...season, ...rules } };
  }

  it("shows the league information, then the saved rules with headings, bullets and bold", async () => {
    const user = userEvent.setup();
    renderSeasonPage(
      defaultPool,
      undefined,
      seasonWithRules({
        rules_text:
          "# League Rules\n\nPlay **fair** and have fun.\nBring sleeves.\n\n## Decks\n- Forty cards\n- **No** proxies",
        rules_updated_at: "2026-11-30T18:00:00Z",
        rules_updated_by_name: "Commander"
      })
    );

    await user.click(await screen.findByRole("button", { name: "Season rules" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 3, name: "League Rules" })).toBeTruthy();
    expect(within(dialog).getByRole("heading", { level: 4, name: "Decks" })).toBeTruthy();
    expect(within(dialog).getByText("fair").tagName).toBe("STRONG");
    const [bullets] = within(dialog).getAllByRole("list");
    expect(within(bullets).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Forty cards",
      "No proxies"
    ]);
    expect(within(bullets).getByText("No").tagName).toBe("STRONG");
    expect(within(dialog).getByText("Last updated Nov 30, 2026 by Commander")).toBeTruthy();
    expect(within(dialog).queryByText(/^Welcome to the Progressive Sealed League Season 4/)).toBeNull();
    const text = dialog.textContent ?? "";
    const leagueInformation = within(dialog).getByRole("region", { name: "League information" });
    expect(text.indexOf(leagueInformation.textContent ?? "")).toBeLessThan(text.indexOf("League Rules"));
    expectSeasonInfoValue(leagueInformation, "Deck minimum", "40 cards");
    expect(within(dialog).queryByText("Configured season settings:")).toBeNull();
  });

  // Rules that start at "##" keep that heading an h3 under the pop-up's h2 title, with the h4 look (#684).
  it('keeps saved rules that start at "##" in heading order', async () => {
    const user = userEvent.setup();
    renderSeasonPage(defaultPool, undefined, seasonWithRules({ rules_text: "## Decks\n- Forty cards" }));

    await user.click(await screen.findByRole("button", { name: "Season rules" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 3, name: "Decks" }).className).toBe("psl-rules-subheading");
    expect(headingProblems()).toEqual([]);
  });

  // The league facts the retired /details overview and summary showed (#521).
  it("shows every league fact first, then the Season 4 rules when none are saved", async () => {
    const user = userEvent.setup();
    const { season } = seasonEnvelope("member", "active") as { season: Record<string, unknown> };
    renderSeasonPage(defaultPool, undefined, {
      season: {
        ...season,
        secondary_selected_set: { id: "set-2", code: "dft", name: "Draft Favorites" },
        secondary_selected_set_id: "set-2",
        included_basic_land_fallback_set: { code: "m21", name: "Core Set 2021" },
        secondary_season_pack_count: 4
      }
    });

    await user.click(await screen.findByRole("button", { name: "Season rules" }));

    const dialog = screen.getByRole("dialog");
    const leagueInformation = within(dialog).getByRole("region", { name: "League information" });
    expectSeasonInfoValue(leagueInformation, "Status", "Active");
    expectSeasonInfoValue(leagueInformation, "Selected set", "Foundations (FDN)");
    expectSeasonInfoValue(leagueInformation, "Selected set", "Basic lands from Core Set 2021 (M21)");
    expectSeasonInfoValue(leagueInformation, "Additional set", "Draft Favorites (DFT)");
    expectSeasonInfoValue(leagueInformation, "Regular season", "Sat, Jun 6, 2026 to Sat, Aug 29, 2026");
    expectSeasonInfoValue(leagueInformation, "Regular season", "Weeks begin Saturday.");
    expectSeasonInfoValue(leagueInformation, "Playoffs", "Sat, Sep 5, 2026 to Sat, Sep 12, 2026");
    expectSeasonInfoValue(leagueInformation, "Playoffs", "All players make the playoffs. With 2 players: a 2-player bracket.");
    expectSeasonInfoValue(leagueInformation, "Deck minimum", "40 cards");
    expectSeasonInfoValue(leagueInformation, "Copy limit", "No copy limit");
    expectSeasonInfoValue(leagueInformation, "Initial packs", "6");
    expectSeasonInfoValue(leagueInformation, "Season packs", "15");
    expectSeasonInfoValue(leagueInformation, "Additional season packs", "4");
    expectSeasonInfoValue(leagueInformation, "Rules timezone", "America/New_York");
    expectSeasonInfoValue(leagueInformation, "Rules timezone", "Participation is invite only.");
    expectSeasonInfoValue(leagueInformation, "Participants", "2 of 8");
    expect(within(leagueInformation).queryByText("Your role")).toBeNull();
    expect(within(leagueInformation).queryByText(/invites?$/i)).toBeNull();
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}/)).toBeNull();
    const text = dialog.textContent ?? "";
    expect(text.indexOf(leagueInformation.textContent ?? "")).toBeLessThan(
      text.indexOf("Welcome to the Progressive Sealed League Season 4")
    );
    expect(within(dialog).queryByText("Configured season settings:")).toBeNull();
  });

  it("shows the day the rules were last updated in the viewer's timezone", async () => {
    switchTimeZone("America/Los_Angeles");
    const user = userEvent.setup();
    renderSeasonPage(
      defaultPool,
      undefined,
      seasonWithRules({
        rules_text: "Play fair.",
        // 1:00 AM on Dec 1 in New York, still 10:00 PM on Nov 30 in Los Angeles.
        rules_updated_at: "2026-12-01T06:00:00Z",
        rules_updated_by_name: "Commander"
      })
    );

    await user.click(await screen.findByRole("button", { name: "Season rules" }));

    expect(within(screen.getByRole("dialog")).getByText("Last updated Nov 30, 2026 by Commander")).toBeTruthy();
  });

  it("shows HTML in the saved rules as plain text", async () => {
    const user = userEvent.setup();
    renderSeasonPage(
      defaultPool,
      undefined,
      seasonWithRules({
        rules_text: '<script>alert("x")</script> <b>loud</b>',
        rules_updated_at: "2026-11-30T18:00:00Z",
        rules_updated_by_name: "Commander"
      })
    );

    await user.click(await screen.findByRole("button", { name: "Season rules" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText('<script>alert("x")</script> <b>loud</b>')).toBeTruthy();
    expect(dialog.querySelector("script")).toBeNull();
    expect(dialog.querySelector("b")).toBeNull();
  });

  it("keeps the Season 4 rules and no Last updated line while the saved rules are blank", async () => {
    const user = userEvent.setup();
    renderSeasonPage(
      defaultPool,
      undefined,
      seasonWithRules({
        rules_text: "  \n",
        rules_updated_at: "2026-11-30T18:00:00Z",
        rules_updated_by_name: "Commander"
      })
    );

    await user.click(await screen.findByRole("button", { name: "Season rules" }));

    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/^Welcome to the Progressive Sealed League Season 4/)).toBeTruthy();
    expect(within(dialog).queryByText(/^Last updated/)).toBeNull();
  });

  it("opens the season rules pop-up from the rules=open link", async () => {
    renderSeasonPage(defaultPool, undefined, seasonEnvelope("member", "scheduled"), "/seasons/season-1?rules=open");

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { name: "Season rules" })).toBeTruthy();
  });

  it("drops rules=open from the location when the pop-up closes, keeping the other params", async () => {
    const user = userEvent.setup();
    const paths: string[] = [];
    renderSeasonPage(
      defaultPool,
      (path, navigationType) => paths.push(`${navigationType} ${path}`),
      seasonEnvelope("member", "scheduled"),
      "/seasons/season-1?tab=info&rules=open"
    );
    await screen.findByRole("dialog");

    await user.click(screen.getAllByRole("button", { name: "Close season rules" })[0]);

    expect(screen.queryByRole("dialog")).toBeNull();
    // REPLACE: closing adds no history entry that Back would reopen the pop-up from.
    await waitFor(() => expect(paths.at(-1)).toBe("REPLACE /seasons/season-1?tab=info"));
  });

  it("searches, filters, sorts, resizes and pages the pool in the browser", async () => {
    const user = userEvent.setup();
    const fetchMock = renderSeasonPage();

    const { dialog } = await openMemberPool(user);
    expect(await within(dialog).findByText("1-30 out of 30 cards")).toBeTruthy();
    const requestsAfterLoad = fetchMock.mock.calls.length;

    await user.selectOptions(within(dialog).getByLabelText("Cards per page"), "25");
    expect(within(dialog).getByText("1-25 out of 30 cards")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Next source page" }));
    expect(within(dialog).getByText("26-30 out of 30 cards")).toBeTruthy();
    expect(within(dialog).getByRole("article", { name: "Pool Card 30" })).toBeTruthy();
    expect(within(dialog).queryByRole("article", { name: "Pool Card 01" })).toBeNull();

    await user.selectOptions(within(dialog).getByLabelText("Cards per page"), "50");
    expect(within(dialog).getByText("1-30 out of 30 cards")).toBeTruthy();

    await user.selectOptions(within(dialog).getByLabelText("Order source cards"), "name_desc");
    expect(within(dialog).getAllByRole("article")[0]?.getAttribute("aria-label")).toBe("Pool Card 30");

    await user.click(within(dialog).getByRole("button", { name: "Rarity" }));
    await user.click(within(dialog).getByRole("checkbox", { name: "Rare" }));
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    expect(within(dialog).getByText("1-3 out of 3 cards")).toBeTruthy();

    await user.type(within(dialog).getByLabelText("Card search", { selector: "input" }), "Pool Card 02");
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    expect(within(dialog).getByText("1 out of 1 card")).toBeTruthy();
    expect(within(dialog).getByRole("article", { name: "Pool Card 02" })).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Reset" }));
    expect(within(dialog).getByText("1-30 out of 30 cards")).toBeTruthy();

    // Filtering happens in the browser: no new requests.
    expect(fetchMock.mock.calls.length).toBe(requestsAfterLoad);
  });

  // Only the included basic lands: every land the player entered stays, a basic Forest too (#469, #797).
  it("hides the included basic lands with Hide lands, together with the other filters, and remembers the choice", async () => {
    const user = userEvent.setup();
    const ixalan = { id: "set-2", code: "xln", name: "Ixalan", released_at: "2017-09-29" };
    const landPool: PoolCard[] = [
      { finish: "nonfoil", name: "Helpful Hunter", quantity: 2, rarity: "common" },
      { finish: "nonfoil", name: "Forest", quantity: 2, rarity: "common", typeLine: "Basic Land — Forest" },
      { finish: "nonfoil", included: true, name: "Plains", quantity: 1, rarity: "common", typeLine: "Basic Land — Plains" },
      { finish: "nonfoil", name: "Evolving Wilds", quantity: 1, rarity: "common", typeLine: "Land" },
      {
        finish: "nonfoil",
        name: "Dryad Arbor",
        quantity: 1,
        rarity: "uncommon",
        set: ixalan,
        typeLine: "Land Creature — Forest Dryad"
      },
      {
        finish: "nonfoil",
        name: "Search for Azcanta",
        quantity: 1,
        rarity: "rare",
        set: ixalan,
        typeLine: "Legendary Enchantment // Legendary Land"
      },
      { finish: "nonfoil", name: "Glacial Fortress", quantity: 1, rarity: "rare", set: ixalan, typeLine: "Land" }
    ];
    renderSeasonPage((ownerId) =>
      ownerId === "user-2"
        ? Promise.resolve(jsonResponse(playerPoolEnvelope("user-2", "Member", landPool)))
        : defaultPool(ownerId)
    );
    const shownCards = (dialog: HTMLElement) =>
      within(dialog)
        .queryAllByRole("article")
        .map((article) => article.getAttribute("aria-label"))
        .sort();
    const searchWith = async (dialog: HTMLElement, choose: () => Promise<void>) => {
      await user.click(within(dialog).getByRole("button", { name: "Reset" }));
      await choose();
      await user.click(within(dialog).getByRole("button", { name: "Search" }));
    };

    let { dialog } = await openMemberPool(user);
    expect(await within(dialog).findByText("1-7 out of 7 cards")).toBeTruthy();
    const hideLands = within(dialog).getByRole("checkbox", { name: "Hide lands" });
    expect(hideLands).toHaveProperty("checked", false);

    await user.click(hideLands);
    const enteredCards = ["Dryad Arbor", "Evolving Wilds", "Forest", "Glacial Fortress", "Helpful Hunter", "Search for Azcanta"];
    expect(shownCards(dialog)).toEqual(enteredCards);
    expect(within(dialog).getByText("1-6 out of 6 cards (lands hidden)")).toBeTruthy();
    // The header keeps the pool's full count: every copy but the included Plains.
    expect(within(dialog).getByText("8 cards")).toBeTruthy();
    expect(window.localStorage.getItem("psl.seasonPool.hideLands")).toBe("true");

    await searchWith(dialog, async () => {
      await user.click(within(dialog).getByRole("button", { name: "Rarity" }));
      await user.click(within(dialog).getByRole("checkbox", { name: "Rare" }));
    });
    expect(shownCards(dialog)).toEqual(["Glacial Fortress", "Search for Azcanta"]);
    expect(within(dialog).getByText("1-2 out of 2 cards (lands hidden)")).toBeTruthy();

    await searchWith(dialog, async () => {
      await user.click(within(dialog).getByRole("button", { name: "Set" }));
      await user.click(within(dialog).getByRole("checkbox", { name: "Foundations (FDN)" }));
    });
    expect(shownCards(dialog)).toEqual(["Evolving Wilds", "Forest", "Helpful Hunter"]);

    // The search matches every land's type line, the hidden Plains' too.
    await searchWith(dialog, () => user.type(within(dialog).getByLabelText("Card search", { selector: "input" }), "land"));
    expect(shownCards(dialog)).toEqual(enteredCards.filter((name) => name !== "Helpful Hunter"));
    // Reset clears the filters, not the remembered Hide lands.
    expect(within(dialog).getByRole("checkbox", { name: "Hide lands" })).toHaveProperty("checked", true);

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    ({ dialog } = await openMemberPool(user));
    expect(await within(dialog).findByText("1-6 out of 6 cards (lands hidden)")).toBeTruthy();
    expect(within(dialog).getByRole("checkbox", { name: "Hide lands" })).toHaveProperty("checked", true);

    await user.click(within(dialog).getByRole("checkbox", { name: "Hide lands" }));
    expect(within(dialog).getByText("1-7 out of 7 cards")).toBeTruthy();
    expect(window.localStorage.getItem("psl.seasonPool.hideLands")).toBe("false");
  });

  it("shows the loading, empty and error states", async () => {
    const user = userEvent.setup();
    let memberPoolResponse: () => Promise<Response> = () => defaultPool("user-2");
    renderSeasonPage((ownerId) => (ownerId === "user-2" ? memberPoolResponse() : defaultPool(ownerId)));

    let releasePool: (response: Response) => void = () => undefined;
    memberPoolResponse = () =>
      new Promise<Response>((resolve) => {
        releasePool = resolve;
      });
    const opened = await openMemberPool(user);
    let dialog = opened.dialog;
    expect(within(dialog).getByText("Loading card pool.")).toBeTruthy();

    await act(async () => {
      releasePool(jsonResponse(playerPoolEnvelope("user-2", "Member", [])));
    });
    expect(await within(dialog).findByText("No cards in this pool yet.")).toBeTruthy();
    expect(within(dialog).getByText("0 cards")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Close" }));

    // The pool route refuses, for example for a player who is no longer active.
    memberPoolResponse = () => Promise.resolve(jsonResponse({ code: "forbidden" }, { status: 403 }));
    await user.click(opened.nameButton);
    dialog = await screen.findByRole("dialog", { name: "Member's card pool, Week 1" });
    expect(await within(dialog).findByText("We could not load this card pool.")).toBeTruthy();
    expect(within(dialog).queryByText("0 cards")).toBeNull();
  });

  // The pool pop-up's checks from the retired /details Card pools panel (#521).
  it("shows a player's whole pool, past the first page", async () => {
    const user = userEvent.setup();
    const bigPool = playerPoolEnvelope(
      "user-2",
      "Member",
      Array.from({ length: 130 }, (_, index) => ({
        finish: "nonfoil",
        name: `Member Card ${String(index + 1).padStart(3, "0")}`,
        quantity: 1,
        rarity: "common"
      }))
    ) as { pool: Record<string, unknown> & { items: unknown[] } };
    // One page of the pool, cut from the request's limit and offset the way the backend pages it.
    const fetchMock = renderSeasonPage((ownerId, url) => {
      if (ownerId !== "user-2") {
        return defaultPool(ownerId);
      }
      const params = new URL(url, "http://localhost").searchParams;
      const limit = Number(params.get("limit"));
      const offset = Number(params.get("offset"));
      return Promise.resolve(
        jsonResponse({
          pool: {
            ...bigPool.pool,
            items: bigPool.pool.items.slice(offset, offset + limit),
            pagination: { limit, offset, has_more: offset + limit < bigPool.pool.items.length }
          }
        })
      );
    });

    const { dialog } = await openMemberPool(user);

    expect(await within(dialog).findByText("130 cards")).toBeTruthy();
    expect(within(dialog).getByText("1-100 out of 130 cards")).toBeTruthy();
    expect(
      fetchMock.mock.calls.map(([url]) => url as string).filter((url) => url.includes("/card-pools/user-2?"))
    ).toEqual([
      // As of the League Table's week, the current Week 1 (#655).
      "/api/v1/seasons/season-1/card-pools/user-2?limit=100&offset=0&week=1",
      "/api/v1/seasons/season-1/card-pools/user-2?limit=100&offset=100&week=1"
    ]);

    // Cards 101-130 come from the second request.
    await user.click(within(dialog).getByRole("button", { name: "Next source page" }));
    expect(within(dialog).getByText("101-130 out of 130 cards")).toBeTruthy();
    expect(within(dialog).getByRole("article", { name: "Member Card 130" })).toBeTruthy();
    expect(within(dialog).queryByRole("article", { name: "Member Card 001" })).toBeNull();
  });

  it("shows the newly chosen player's pool, not the last one, even when the last one loads later", async () => {
    const user = userEvent.setup();
    let releaseMemberPool: () => void = () => undefined;
    renderSeasonPage((ownerId) =>
      ownerId === "user-2"
        ? new Promise<Response>((resolve) => {
            releaseMemberPool = () => resolve(jsonResponse(playerPoolEnvelope("user-2", "Member", memberPool)));
          })
        : defaultPool(ownerId)
    );

    const { dialog: memberDialog } = await openMemberPool(user);
    expect(within(memberDialog).getByText("Loading card pool.")).toBeTruthy();
    await user.click(within(memberDialog).getByRole("button", { name: "Close" }));
    const standings = screen.getByRole("table", { name: "Current standings" });
    await user.click(within(standings).getByRole("button", { name: "View Draft Fan's card pool" }));
    const dialog = await screen.findByRole("dialog", { name: "Draft Fan's card pool, Week 1" });
    expect(await within(dialog).findByRole("article", { name: "Helpful Hunter" })).toBeTruthy();

    await act(async () => {
      releaseMemberPool();
      // A macrotask boundary lets the older load run to its end.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(dialog).getByText("3 cards")).toBeTruthy();
    expect(within(dialog).getByRole("article", { name: "Helpful Hunter" })).toBeTruthy();
    expect(within(dialog).queryByRole("article", { name: "Pool Card 01" })).toBeNull();
  });

  it("closes with Escape and the background, returns focus to the name, and reopens with no filters on page 1", async () => {
    const user = userEvent.setup();
    renderSeasonPage();

    const { nameButton } = await openMemberPool(user);
    let dialog = screen.getByRole("dialog", { name: "Member's card pool, Week 1" });
    expect(await within(dialog).findByText("1-30 out of 30 cards")).toBeTruthy();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));

    await user.selectOptions(within(dialog).getByLabelText("Cards per page"), "25");
    expect(within(dialog).getByText("1-25 out of 30 cards")).toBeTruthy();
    await user.type(within(dialog).getByLabelText("Card search", { selector: "input" }), "Pool Card");
    await user.click(within(dialog).getByRole("button", { name: "Next source page" }));
    expect(within(dialog).getByText("26-30 out of 30 cards")).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(nameButton);

    await user.click(nameButton);
    dialog = await screen.findByRole("dialog", { name: "Member's card pool, Week 1" });
    expect(await within(dialog).findByText("1-30 out of 30 cards")).toBeTruthy();
    expect((within(dialog).getByLabelText("Cards per page") as HTMLSelectElement).value).toBe("100");
    expect((within(dialog).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement).value).toBe("");
    expect((within(dialog).getByLabelText("Card pool page") as HTMLSelectElement).value).toBe("1");

    await user.click(screen.getByRole("button", { name: "Close Member's card pool, Week 1" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(nameButton);
  });

  it("returns focus to the name even when the click did not focus it", async () => {
    renderSeasonPage();
    const standings = await screen.findByRole("table", { name: "Current standings" });
    const nameButton = within(standings).getByRole("button", { name: "View Member's card pool" });

    // Safari on macOS does not focus a button on click; fireEvent.click, unlike userEvent, leaves focus where it was.
    within(standings).getByRole("button", { name: "View Draft Fan's card pool" }).focus();
    fireEvent.click(nameButton);
    const dialog = await screen.findByRole("dialog", { name: "Member's card pool, Week 1" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(nameButton);
  });

  it("keeps Tab and Shift+Tab inside the pop-up, also from the dialog itself", async () => {
    const user = userEvent.setup();
    renderSeasonPage();

    const { dialog } = await openMemberPool(user);
    expect(await within(dialog).findByText("1-30 out of 30 cards")).toBeTruthy();
    const closeButton = within(dialog).getByRole("button", { name: "Close" });
    // The last card on the page; each card opens its card pop-up (#328).
    const lastControl = within(dialog).getByRole("button", { name: "View details for Pool Card 30" });
    expect(document.activeElement).toBe(closeButton);

    await user.tab({ shift: true });
    expect(document.activeElement).toBe(lastControl);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);

    // A click on the dialog's own background focuses the dialog; Shift+Tab from there must not reach the page.
    dialog.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(lastControl);
    dialog.focus();
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
  });

  it("opens a pool card's pop-up from a grid tile and a table row, with only the printed card", async () => {
    const user = userEvent.setup();
    const fetchMock = renderSeasonPage();

    const { dialog } = await openMemberPool(user);
    expect(await within(dialog).findByText("1-30 out of 30 cards")).toBeTruthy();
    const requestsAfterLoad = fetchMock.mock.calls.length;

    const tile = within(dialog).getByRole("article", { name: "Pool Card 01" });
    await user.click(within(tile).getByRole("button", { name: "View details for Pool Card 01" }));
    let cardDialog = screen.getByRole("dialog", { name: "Pool Card 01 details" });
    expect(within(cardDialog).getByRole("heading", { name: "Pool Card 01" })).toBeTruthy();
    expect(within(cardDialog).getByText("When Helpful Hunter enters, gain 1 life.")).toBeTruthy();

    // Another player's pool: none of the signed-in player's copies, decks or card record.
    expect(within(cardDialog).queryByText(/You own|Loading your/)).toBeNull();
    expect(within(cardDialog).queryByRole("group", { name: "Printings you own" })).toBeNull();
    expect(within(cardDialog).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(cardDialog).queryByText("In your decks")).toBeNull();
    expect(within(cardDialog).queryByText("Card record")).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(requestsAfterLoad);

    await user.click(within(cardDialog).getByRole("button", { name: "Close card details" }));
    expect(screen.queryByRole("dialog", { name: "Pool Card 01 details" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Member's card pool, Week 1" })).toBe(dialog);

    // A click anywhere on a table row opens its card.
    await user.click(within(dialog).getByRole("button", { name: "Table view" }));
    const row = within(within(dialog).getByRole("table", { name: "Member's cards" })).getByRole("row", {
      name: /Pool Card 02/
    });
    await user.click(within(row).getByText("Creature - Cat"));
    cardDialog = screen.getByRole("dialog", { name: "Pool Card 02 details" });
    expect(within(cardDialog).getByText("When Helpful Hunter enters, gain 1 life.")).toBeTruthy();
    expect(within(cardDialog).queryByText(/You own|Loading your/)).toBeNull();

    await user.click(within(cardDialog).getByRole("button", { name: "Close card details" }));
    expect(screen.queryByRole("dialog", { name: "Pool Card 02 details" })).toBeNull();
    expect(document.activeElement).toBe(within(row).getByRole("button", { name: "View details for Pool Card 02" }));
    expect(fetchMock.mock.calls.length).toBe(requestsAfterLoad);
  });

  it("closes only the card pop-up with Escape, keeping the pool's search, page and view", async () => {
    const user = userEvent.setup();
    renderSeasonPage();

    const { dialog, nameButton } = await openMemberPool(user);
    expect(await within(dialog).findByText("1-30 out of 30 cards")).toBeTruthy();
    await user.selectOptions(within(dialog).getByLabelText("Cards per page"), "25");
    await user.type(within(dialog).getByLabelText("Card search", { selector: "input" }), "Pool Card");
    await user.click(within(dialog).getByRole("button", { name: "Search" }));
    await user.click(within(dialog).getByRole("button", { name: "Next source page" }));

    const tileButton = within(within(dialog).getByRole("article", { name: "Pool Card 27" })).getByRole("button", {
      name: "View details for Pool Card 27"
    });
    await user.click(tileButton);
    expect(screen.getByRole("dialog", { name: "Pool Card 27 details" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pool Card 27 details" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Member's card pool, Week 1" })).toBe(dialog);
    expect(document.activeElement).toBe(tileButton);
    expect(within(dialog).getByText("26-30 out of 30 cards")).toBeTruthy();
    expect((within(dialog).getByLabelText("Card search", { selector: "input" }) as HTMLInputElement).value).toBe("Pool Card");

    // The table view stays too.
    await user.click(within(dialog).getByRole("button", { name: "Table view" }));
    const rowButton = within(dialog).getByRole("button", { name: "View details for Pool Card 28" });
    await user.click(rowButton);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pool Card 28 details" })).toBeNull();
    expect(document.activeElement).toBe(rowButton);
    expect(within(dialog).getByRole("table", { name: "Member's cards" })).toBeTruthy();
    expect(within(dialog).getByText("26-30 out of 30 cards")).toBeTruthy();

    // A second Escape closes the pool as before.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(nameButton);
  });

  it("opens a pool card's pop-up with Enter on the focused card, in grid and table view", async () => {
    const user = userEvent.setup();
    renderSeasonPage();

    const { dialog } = await openMemberPool(user);
    expect(await within(dialog).findByText("1-30 out of 30 cards")).toBeTruthy();

    within(dialog).getByRole("button", { name: "View details for Pool Card 03" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Pool Card 03 details" })).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.click(within(dialog).getByRole("button", { name: "Table view" }));
    within(dialog).getByRole("button", { name: "View details for Pool Card 04" }).focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Pool Card 04 details" })).toBeTruthy();
  });

  it("keeps the corner Close button unclipped", () => {
    const css = readFileSync("src/styles/app.css", "utf8");
    const modalRule = css.match(/\.psl-season-player-pool-modal \{[^}]+\}/)?.[0] ?? "";

    expect(modalRule).toContain("position: relative");
    expect(modalRule).toContain("overflow: visible");
  });
});

describe("season page weekly board match details", () => {
  // The signed-in viewer is Planeswalker (user-1).
  const userIds: Record<string, string> = { Planeswalker: "user-1", Member: "user-2" };

  function boardPlayer(name: string) {
    return { id: userIds[name] ?? `user-${name.toLowerCase()}`, username: name.toLowerCase(), display_name: name };
  }

  function boardMatch(
    id: string,
    week: 1 | 2,
    [playerOne, playerTwo]: [string, string],
    matchStatus: "cancelled" | "completed" | "forfeit" | "scheduled",
    summaryStatus: "cancelled" | "confirmed" | "dispute" | "entered" | "forfeit" | "tbd"
  ): Record<string, unknown> {
    const hasWinner = summaryStatus === "confirmed" || summaryStatus === "forfeit";
    return {
      id,
      round_number: week,
      round_label: `Week ${week}`,
      round_start_date: week === 1 ? "2026-06-06" : "2026-06-13",
      status: matchStatus,
      is_bye: false,
      is_main_table: false,
      player_one: boardPlayer(playerOne),
      player_two: boardPlayer(playerTwo),
      bye_player: null,
      agreed_match_time_at: null,
      agreed_match_time_set_by_user_id: null,
      result_summary: {
        status: summaryStatus,
        winner_user_id: hasWinner ? boardPlayer(playerOne).id : null,
        player_one_game_wins: hasWinner ? 2 : null,
        player_two_game_wins: hasWinner ? (summaryStatus === "forfeit" ? 0 : 1) : null,
        display_text: summaryStatus === "entered" ? "Awaiting confirmation" : "TBD"
      }
    };
  }

  function boardScheduleEnvelope(): unknown {
    const envelope = scheduleEnvelope() as { schedule: Record<string, unknown> & { rounds: unknown[] } };
    return {
      schedule: {
        ...envelope.schedule,
        rounds: [
          ...envelope.schedule.rounds,
          { id: "round-2", round_number: 2, label: "Week 2", round_start_date: "2026-06-13" }
        ],
        matches: [
          boardMatch("match-own", 1, ["Planeswalker", "Member"], "scheduled", "tbd"),
          boardMatch("match-confirmed", 1, ["Ana", "Ben"], "completed", "confirmed"),
          boardMatch("match-forfeit", 1, ["Cal", "Dee"], "forfeit", "forfeit"),
          boardMatch("match-cancelled", 1, ["Eve", "Fay"], "cancelled", "cancelled"),
          // A match still to play reads "tbd"; an entered result waits for confirmation (#498).
          boardMatch("match-pending", 1, ["Gus", "Hal"], "scheduled", "entered"),
          boardMatch("match-disputed", 1, ["Ivy", "Jon"], "scheduled", "dispute"),
          // The second seat wins 2-0 (#676).
          {
            ...boardMatch("match-second-seat-win", 1, ["Lee", "Max"], "completed", "confirmed"),
            result_summary: {
              status: "confirmed",
              winner_user_id: boardPlayer("Max").id,
              player_one_game_wins: 0,
              player_two_game_wins: 2,
              display_text: "TBD"
            }
          },
          byeMatchFixture("match-bye", boardPlayer("Kim")),
          boardMatch("match-own-disputed", 2, ["Member", "Planeswalker"], "scheduled", "dispute"),
          boardMatch("match-week-2-confirmed", 2, ["Cal", "Ana"], "completed", "confirmed"),
          boardMatch("match-week-2-pending", 2, ["Ben", "Dee"], "scheduled", "tbd"),
          boardMatch("match-week-2-disputed", 2, ["Eve", "Fay"], "scheduled", "dispute"),
          {
            ...byeMatchFixture("match-bye-2", boardPlayer("Gus")),
            round_number: 2,
            round_label: "Week 2",
            round_start_date: "2026-06-13"
          }
        ]
      }
    };
  }

  function renderBoard() {
    const responseFor = (url: string): unknown => {
      if (url.includes("/card-pool/breakdown")) {
        return poolBreakdownEnvelope();
      }
      if (url.includes("/standings")) {
        return standingsEnvelope();
      }
      if (url.includes("/schedule")) {
        return boardScheduleEnvelope();
      }
      if (url.includes("/playoffs")) {
        return playoffBracketEnvelope("published");
      }
      if (url.endsWith("/seasons/season-1")) {
        return seasonEnvelope("member", "scheduled");
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) =>
        Promise.resolve().then(() => jsonResponse(responseFor(url)))
      ) as unknown as typeof fetch;
    answerStandings();
    renderAt("/seasons/season-1");
  }

  // matchId null: the row has no Match details link.
  function expectMatchDetails(board: HTMLElement, pairing: string, matchId: string | null) {
    const row = within(board).getByRole("article", { name: new RegExp(`: ${pairing}$`) });
    const link = within(row).queryByRole("link", { name: `Match details for ${pairing}` });
    if (matchId === null) {
      expect(link).toBeNull();
      return;
    }
    expect(link?.textContent).toBe("Match details ›");
    expect(link?.getAttribute("href")).toBe(`/seasons/season-1/matches/${matchId}`);
  }

  function expectWeekOneRule(board: HTMLElement) {
    expectMatchDetails(board, "Planeswalker vs Member", "match-own");
    expectMatchDetails(board, "Ana vs Ben", "match-confirmed");
    expectMatchDetails(board, "Cal vs Dee", "match-forfeit");
    expectMatchDetails(board, "Eve vs Fay", "match-cancelled");
    expectMatchDetails(board, "Gus vs Hal", null);
    expectMatchDetails(board, "Ivy vs Jon", null);
    expect(within(within(board).getByRole("article", { name: "Bye: Kim" })).queryByRole("link")).toBeNull();
  }

  it("shows Match details on the viewer's own match and on other pairs' confirmed, forfeit and cancelled matches", async () => {
    renderBoard();

    expectWeekOneRule(await screen.findByLabelText("Week 1 pairings"));
  });

  it("shows Awaiting confirmation for a result entered but not yet confirmed", async () => {
    renderBoard();

    const board = await screen.findByLabelText("Week 1 pairings");
    const entered = within(board).getByRole("article", { name: /: Gus vs Hal$/ });
    expect(within(entered).getByText("Awaiting confirmation")).toBeTruthy();
    const open = within(board).getByRole("article", { name: /: Planeswalker vs Member$/ });
    expect(within(open).queryByText("Awaiting confirmation")).toBeNull();
  });

  it("puts the winner's games first beside the winner's name, whichever seat won (#676)", async () => {
    renderBoard();

    const board = await screen.findByLabelText("Week 1 pairings");
    const resultOf = (pairing: string) =>
      within(board)
        .getByRole("article", { name: new RegExp(`: ${pairing}$`) })
        .querySelector(".psl-season-status")?.textContent;
    expect(resultOf("Lee vs Max")).toBe("Max won 2-0");
    expect(resultOf("Ana vs Ben")).toBe("Ana won 2-1");
  });

  it("applies the same rule to every week in the week picker", async () => {
    const user = userEvent.setup();
    renderBoard();

    const matchRegion = await screen.findByRole("region", { name: /^Week \d+ matches$/ });
    const weekPicker = screen.getByRole("combobox", { name: "Week" });

    await user.selectOptions(weekPicker, "round-2");
    const weekTwo = within(matchRegion).getByLabelText("Week 2 pairings");
    expectMatchDetails(weekTwo, "Member vs Planeswalker", "match-own-disputed");
    expectMatchDetails(weekTwo, "Cal vs Ana", "match-week-2-confirmed");
    expectMatchDetails(weekTwo, "Ben vs Dee", null);
    expectMatchDetails(weekTwo, "Eve vs Fay", null);
    expect(within(within(weekTwo).getByRole("article", { name: "Bye: Gus" })).queryByRole("link")).toBeNull();

    await user.selectOptions(weekPicker, "round-1");
    expectWeekOneRule(within(matchRegion).getByLabelText("Week 1 pairings"));
  });
});

describe("match page decks played", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // A snapshot card carries its printing's summary, so the deck pop-up needs no card search (#468).
  function deckCard(
    id: string,
    name: string,
    collectorNumber: string,
    {
      colors = ["R"],
      manaCost = "{R}",
      manaValue = "1",
      rarity = "common",
      typeLine = "Instant"
    }: { colors?: string[]; manaCost?: string | null; manaValue?: string; rarity?: string; typeLine?: string } = {}
  ): unknown {
    return {
      card_printing_id: id,
      card_name: name,
      set_code: "clu",
      collector_number: collectorNumber,
      card: {
        id,
        name,
        set: {
          id: "set-clu",
          code: "clu",
          name: "Ravnica: Clue Edition",
          released_at: "2024-02-23",
          icon_svg_uri: null,
          group_code: null,
          group_name: null
        },
        collector_number: collectorNumber,
        rarity,
        mana_cost: manaCost,
        cmc: manaValue,
        type_line: typeLine,
        oracle_text: `${name} rules text.`,
        power: null,
        toughness: null,
        colors,
        color_identity: colors,
        keywords: [],
        layout: "normal",
        image_uris: { small: `https://cards.scryfall.io/small/front/${id}.jpg` },
        finishes: ["nonfoil"]
      }
    };
  }

  function basicLand(id: string, name: string, collectorNumber: string): unknown {
    return deckCard(id, name, collectorNumber, { colors: [], manaCost: null, manaValue: "0", typeLine: `Basic Land - ${name}` });
  }

  function deckSubmission(
    userId: string,
    deckName: string | null,
    cards: unknown[] = [],
    currentDeckName: string | null = deckName
  ): unknown {
    const deckId = deckName ? `deck-${userId}` : null;
    return {
      id: `submission-${userId}`,
      user_id: userId,
      winner_user_id: "user-1",
      player_one_game_wins: 2,
      player_two_game_wins: 1,
      note: null,
      season_deck_id: deckId,
      season_deck_name: deckName,
      has_deck: deckName !== null,
      submitted_deck: deckName
        ? { season_deck_id: deckId, season_deck_name: deckName, current_deck_name: currentDeckName, cards }
        : null,
      submitted_at: "2026-06-07T20:30:00Z",
      kind: "entry",
      updated_at: "2026-06-07T20:30:00Z"
    };
  }

  const burnDeck = deckSubmission("user-1", "Burn", [
    deckCard("printing-bolt", "Lightning Bolt", "141", { rarity: "uncommon" }),
    basicLand("printing-mountain", "Mountain", "270"),
    deckCard("printing-bolt", "Lightning Bolt", "141", { rarity: "uncommon" }),
    deckCard("printing-shock", "Shock", "9")
  ]);
  // Two Island printings stack under one name with the highest collector number, as in the deck builder.
  const controlDeck = deckSubmission("user-2", "Control", [
    basicLand("printing-island", "Island", "265"),
    deckCard("printing-counterspell", "Counterspell", "50", {
      colors: ["U"],
      manaCost: "{U}{U}",
      manaValue: "2",
      rarity: "uncommon"
    }),
    basicLand("printing-island-2", "Island", "266")
  ]);

  // No card search route: the deck pop-up must not need one (#468). A null result is a match without one.
  function renderMatchPage(
    result: unknown,
    {
      agreedAt = "2026-06-07T20:00:00Z",
      matchStatus = "completed",
      path = "/seasons/season-1/matches/match-1",
      respond,
      role = "member",
      // A commissioner's account holds the Commissioner role's matches.write (#902).
      user = verifiedUserResponse(["user"], null, role === "commissioner" ? ["matches.write"] : [])
    }: {
      agreedAt?: string;
      matchStatus?: "cancelled" | "completed" | "forfeit" | "scheduled";
      path?: string;
      // Answers a request first, for a response the test holds back.
      respond?: (url: string) => Promise<Response> | undefined;
      role?: "commissioner" | "member";
      user?: Response;
    } = {}
  ) {
    const responseFor = (url: string): Response | Promise<Response> => {
      const customResponse = respond?.(url);
      if (customResponse) {
        return customResponse;
      }
      if (url.includes("/matches/match-1/result")) {
        return result === null ? noResultResponse() : jsonResponse(result);
      }
      if (url.includes("/decks/")) {
        return jsonResponse(seasonDecksEnvelope());
      }
      if (url.endsWith("/seasons/season-1/standings")) {
        return jsonResponse(standingsEnvelope());
      }
      if (url.includes("/schedule")) {
        return jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", agreedAt, matchStatus));
      }
      if (url.endsWith("/seasons/season-1")) {
        return jsonResponse(seasonEnvelope(role, "active"));
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(user)
      .mockImplementation((url: string) => Promise.resolve().then(() => responseFor(url)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    renderAt(path);
    return fetchMock;
  }

  function deckUsedPanel(): HTMLElement {
    return screen.getByRole("region", { name: "Decks" });
  }

  // The Decks card's line for each player, in match order, once the result has loaded: its tag shows then (#734).
  async function deckUsedLines(): Promise<string[]> {
    await screen.findByRole("heading", { name: "Planeswalker vs Member" });
    await waitFor(() => expect(resultPanel().querySelector(".psl-match-panel-head .psl-season-status")).not.toBeNull());
    return Array.from(
      deckUsedPanel().querySelectorAll("dt"),
      (term) => `${term.textContent}: ${term.nextElementSibling?.textContent}`
    );
  }

  // A final result shows how it was decided, with no deck lines; the Decks card has them (#490, #733).
  function expectNoDeckLinesInResult() {
    const result = resultPanel();
    expect(within(result).queryByText(/Deck:|No deck submitted|Shown when the result is confirmed|Not submitted yet/)).toBeNull();
    expect(within(result).queryByRole("button", { name: /^(Burn|Control)$/ })).toBeNull();
  }

  function trailLines(): string[] {
    return within(screen.getByRole("list", { name: "How it was decided" }))
      .getAllByRole("listitem")
      .map((line) => line.textContent ?? "");
  }

  async function openDeck(
    user: ReturnType<typeof userEvent.setup>,
    deckName: string,
    title: string
  ): Promise<{ deckButton: HTMLElement; dialog: HTMLElement }> {
    await deckUsedLines();
    const deckButton = within(deckUsedPanel()).getByRole("button", { name: deckName });
    await user.click(deckButton);
    return { deckButton, dialog: screen.getByRole("dialog", { name: title }) };
  }

  function stackNames(dialog: HTMLElement): string[] {
    return within(dialog)
      .getAllByRole("article")
      .map((stack) => stack.getAttribute("aria-label") ?? "");
  }

  it("lists each player's deck played in the Decks card, in match order, as a link with its name", async () => {
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));

    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn", "Member: Control"]);
    const panel = deckUsedPanel();
    expect(within(panel).getByRole("button", { name: "Burn" })).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Control" })).toBeTruthy();
    // A link to the deck pop-up, not a list of its cards.
    expect(within(panel).queryByText(/Lightning Bolt/)).toBeNull();
    // The current name equals the submitted one, so no brackets.
    expect(within(panel).queryByText(/\(/)).toBeNull();

    expect(within(deckUsedPanel()).getByText("Open in the deck viewer")).toBeTruthy();
    expect(trailLines()).toEqual([
      "Planeswalker entered Planeswalker won 2–1Sun, Jun 7, 4:30 PM EDT",
      "Member entered Planeswalker won 2–1Sun, Jun 7, 4:30 PM EDT"
    ]);
    expectNoDeckLinesInResult();
  });

  it("shows a deck's current name in small brackets only when it differs from the submitted name", async () => {
    const renamedBurn = { ...(burnDeck as Record<string, unknown>) };
    renamedBurn.submitted_deck = { ...(renamedBurn.submitted_deck as Record<string, unknown>), current_deck_name: "Big Burn" };
    // A deck that is gone has no current name.
    const goneControl = { ...(controlDeck as Record<string, unknown>) };
    goneControl.submitted_deck = { ...(goneControl.submitted_deck as Record<string, unknown>), current_deck_name: null };
    renderMatchPage(matchResultEnvelope("confirmed", [renamedBurn, goneControl]));

    // Old name (now Current name), as the mockup writes it (#466, #792).
    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn (now Big Burn)", "Member: Control"]);
    const currentName = within(deckUsedPanel()).getByText("(now Big Burn)");
    expect(currentName.tagName).toBe("SMALL");
    expect(currentName.className).toContain("psl-result-note");
    expect(within(deckUsedPanel()).getByRole("button", { name: "Burn" })).toBeTruthy();
    expect(within(deckUsedPanel()).getByRole("button", { name: "Control" })).toBeTruthy();
  });

  it("shows a deleted deck's stored name and snapshot cards (#511)", async () => {
    const user = userEvent.setup();
    // Deleting the deck clears its id; the result keeps the name and cards it stored.
    const deletedControl: Record<string, unknown> = { ...(controlDeck as Record<string, unknown>), season_deck_id: null };
    deletedControl.submitted_deck = {
      ...(deletedControl.submitted_deck as Record<string, unknown>),
      season_deck_id: null,
      current_deck_name: null
    };
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, deletedControl]));

    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn", "Member: Control"]);
    const { dialog } = await openDeck(user, "Control", "Member's deck: Control");
    expect(stackNames(dialog)).toEqual(expect.arrayContaining(["Counterspell", "Island"]));
  });

  it("titles a renamed deck's pop-up with the name it was played under, then its name now (#466)", async () => {
    const user = userEvent.setup();
    const renamedBurn = { ...(burnDeck as Record<string, unknown>) };
    renamedBurn.submitted_deck = { ...(renamedBurn.submitted_deck as Record<string, unknown>), current_deck_name: "Big Burn" };
    renderMatchPage(matchResultEnvelope("confirmed", [renamedBurn, controlDeck]));

    const { dialog } = await openDeck(user, "Burn", "Planeswalker's deck: Burn (Big Burn)");
    expect(within(dialog).getByRole("heading", { name: "Planeswalker's deck: Burn (Big Burn)" })).toBeTruthy();
  });

  it("styles the deck name as a link", () => {
    const css = readFileSync("src/styles/app.css", "utf8");
    const linkRule = css.match(/\.psl-result-deck-link \{[^}]+\}/)?.[0] ?? "";

    expect(linkRule).toContain("color: var(--psl-deck-link)");
    expect(linkRule).toContain("text-decoration: underline");
    // #452's inline card list is gone.
    expect(css).not.toContain(".psl-result-deck-cards");
  });

  it("opens a played deck in its own window, or in-page with a note when the browser blocks it", async () => {
    const user = userEvent.setup();
    const opened = { focus: vi.fn() } as unknown as Window;
    vi.mocked(window.open).mockReturnValue(opened);
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));
    await deckUsedLines();
    const deckButton = within(deckUsedPanel()).getByRole("button", { name: "Control" });

    await user.click(deckButton);
    expect(window.open).toHaveBeenCalledWith(
      "/window/seasons/season-1/matches/match-1/decks/submission-user-2?player=Member",
      "psl-deck",
      "popup,width=1200,height=850"
    );
    expect(opened.focus).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    vi.mocked(window.open).mockReturnValue(null);
    await user.click(deckButton);
    const dialog = screen.getByRole("dialog", { name: "Member's deck: Control" });
    expect(within(dialog).getByText("Your browser blocked the window, so it's shown here.")).toBeTruthy();
  });

  it("opens a played deck's card in the in-page pop-up with its details only, never in a window (#328, #523)", async () => {
    const user = userEvent.setup();
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));
    const { dialog } = await openDeck(user, "Burn", "Planeswalker's deck: Burn");
    const cardButton = within(within(dialog).getByRole("article", { name: "Lightning Bolt" })).getByRole("button", {
      name: "View details for Lightning Bolt"
    });
    // The browser would open a window now; the card still opens in-page.
    vi.mocked(window.open).mockClear().mockReturnValue({ focus: vi.fn() } as unknown as Window);

    await user.click(cardButton);

    expect(window.open).not.toHaveBeenCalled();
    const cardDialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(cardDialog).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(cardDialog).queryByText(/blocked the window/)).toBeNull();
  });

  it("filters and counts a played deck's cards by the colors the server saved (#835)", async () => {
    const user = userEvent.setup();
    const colorDeck = deckSubmission("user-1", "Colors", [
      // Hybrid mana: black and green.
      deckCard("printing-daniels", "Daniels, Temporal Agent", "1", { colors: ["B", "G"], manaCost: "{2}{B/G}{B/G}" }),
      // Devoid: colorless, though its cost has {B}.
      deckCard("printing-disregard", "Complete Disregard", "2", { colors: [], manaCost: "{2}{B}" }),
      // No mana cost, and still blue.
      deckCard("printing-vision", "Ancestral Vision", "3", { colors: ["U"], manaCost: null })
    ]);
    renderMatchPage(matchResultEnvelope("confirmed", [colorDeck, controlDeck]));
    const { dialog } = await openDeck(user, "Colors", "Planeswalker's deck: Colors");

    const colorRows = within(within(dialog).getByRole("list", { name: "Colors" })).getAllByRole("listitem");
    expect(colorRows.map((row) => row.textContent)).toEqual(["Blue: 1", "Black: 1", "Green: 1", "Colorless: 1"]);
    const shown: Record<string, string[]> = {};
    for (const color of ["B", "G", "U", "C"]) {
      if (!within(dialog).queryByRole("checkbox", { name: color })) {
        await user.click(within(dialog).getByRole("button", { name: "Deck mana" }));
      }
      await user.click(within(dialog).getByRole("checkbox", { name: color }));
      shown[color] = stackNames(dialog);
      await user.click(within(dialog).getByRole("checkbox", { name: color }));
    }
    expect(shown).toEqual({
      B: ["Daniels, Temporal Agent"],
      G: ["Daniels, Temporal Agent"],
      U: ["Ancestral Vision"],
      C: ["Complete Disregard"]
    });
  });

  it("opens a read-only deck pop-up with the deck info, card count and stacks", async () => {
    const user = userEvent.setup();
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));

    const { deckButton, dialog } = await openDeck(user, "Burn", "Planeswalker's deck: Burn");
    expect(within(dialog).getByRole("heading", { name: "Planeswalker's deck: Burn" })).toBeTruthy();
    // Focus moves in on open, like the pool pop-up.
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
    expect(within(dialog).getByText("4 cards")).toBeTruthy();

    // The deck view's info panel, from the snapshot alone: the land stays out of colors and curve.
    expect(within(dialog).getByText("Deck composition")).toBeTruthy();
    const colorRows = within(within(dialog).getByRole("list", { name: "Colors" })).getAllByRole("listitem");
    expect(colorRows.map((row) => row.textContent)).toContain("Red: 3");
    const curveRows = within(within(dialog).getByRole("list", { name: "Mana value curve" })).getAllByRole("listitem");
    expect(curveRows.map((row) => row.textContent)).toContain("1: 3");

    // Stacks with quantities, in the card windows' default collector-number order.
    expect(stackNames(dialog)).toEqual(["Shock", "Lightning Bolt", "Mountain"]);
    expect(within(within(dialog).getByRole("article", { name: "Lightning Bolt" })).getByText("×2")).toBeTruthy();
    expect(within(dialog).getByText("1-3 out of 3 cards")).toBeTruthy();
    expect(within(dialog).getByText("4 total cards")).toBeTruthy();

    // Read-only: no editing, selection, ownership tags, copy, delete or export.
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    expect(within(dialog).queryByRole("button", { name: /Delete|Copy|Export|Save|Discard/ })).toBeNull();
    expect(within(dialog).queryByText(/Ownership/)).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(deckButton);

    await user.click(deckButton);
    await user.click(screen.getByRole("button", { name: "Close Planeswalker's deck: Burn" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(deckButton);
  });

  it("filters, sorts and switches between grid and table like the deck view", async () => {
    const user = userEvent.setup();
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));
    const { dialog } = await openDeck(user, "Burn", "Planeswalker's deck: Burn");

    // The deck view's filters apply as they are chosen and offer only what the deck holds.
    await user.click(within(dialog).getByRole("button", { name: "Deck mana" }));
    expect(within(dialog).queryByRole("checkbox", { name: "U" })).toBeNull();
    await user.click(within(dialog).getByRole("checkbox", { name: "C" }));
    expect(stackNames(dialog)).toEqual(["Mountain"]);
    await user.click(within(dialog).getByRole("button", { name: "Reset deck filters" }));
    expect(stackNames(dialog)).toEqual(["Shock", "Lightning Bolt", "Mountain"]);

    await user.type(within(dialog).getByLabelText("Deck search"), "bolt");
    expect(stackNames(dialog)).toEqual(["Lightning Bolt"]);
    expect(within(dialog).getByText("2 total cards")).toBeTruthy();
    await user.clear(within(dialog).getByLabelText("Deck search"));

    await user.selectOptions(within(dialog).getByLabelText("Order deck cards"), "name_asc");
    expect(stackNames(dialog)).toEqual(["Lightning Bolt", "Mountain", "Shock"]);

    await user.click(within(dialog).getByRole("button", { name: "Table view" }));
    expect(within(dialog).queryByRole("article")).toBeNull();
    const rows = within(within(dialog).getByRole("table", { name: "Burn cards" })).getAllByRole("row").slice(1);
    expect(rows.map((row) => within(row).getAllByRole("cell").map((cell) => cell.textContent))).toEqual([
      ["Lightning Bolt", "1", "Instant", "Ravnica: Clue Edition", "Uncommon", "2"],
      ["Mountain", "0", "Basic Land - Mountain", "Ravnica: Clue Edition", "Common", "1"],
      ["Shock", "1", "Instant", "Ravnica: Clue Edition", "Common", "1"]
    ]);

    await user.click(within(dialog).getByRole("button", { name: "Grid view" }));
    expect(stackNames(dialog)).toEqual(["Lightning Bolt", "Mountain", "Shock"]);
  });

  it("opens a card's pop-up with details only, without a card search, and Escape closes it first", async () => {
    const user = userEvent.setup();
    const fetchMock = renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));
    const { deckButton, dialog } = await openDeck(user, "Burn", "Planeswalker's deck: Burn");

    const cardButton = within(within(dialog).getByRole("article", { name: "Lightning Bolt" })).getByRole("button", {
      name: "View details for Lightning Bolt"
    });
    await user.click(cardButton);
    const cardDialog = screen.getByRole("dialog", { name: "Lightning Bolt details" });
    expect(within(cardDialog).getByText("Lightning Bolt rules text.")).toBeTruthy();
    expect(within(cardDialog).getByText(/\(CLU\) #141/)).toBeTruthy();
    // Card details only (#328): no owned copies, decks or card record.
    expect(within(cardDialog).queryByText(/You own|Loading your/)).toBeNull();
    expect(within(cardDialog).queryByRole("group", { name: "Printings you own" })).toBeNull();
    expect(within(cardDialog).queryByRole("group", { name: "Card use" })).toBeNull();
    expect(within(cardDialog).queryByText("Card record")).toBeNull();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Lightning Bolt details" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Planeswalker's deck: Burn" })).toBe(dialog);
    expect(document.activeElement).toBe(cardButton);

    // A table row opens its card too.
    await user.click(within(dialog).getByRole("button", { name: "Table view" }));
    await user.click(within(within(dialog).getByRole("row", { name: /Shock/ })).getByText("Common"));
    expect(screen.getByRole("dialog", { name: "Shock details" })).toBeTruthy();
    await user.keyboard("{Escape}");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(deckButton);
    // The match result brought every card: no card search was made.
    expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/cards/"))).toEqual([]);
  });

  it("stacks a card's printings under the highest collector number, as in the deck builder", async () => {
    const user = userEvent.setup();
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));
    const { dialog } = await openDeck(user, "Control", "Member's deck: Control");

    expect(within(dialog).getByText("3 cards")).toBeTruthy();
    expect(stackNames(dialog)).toEqual(["Counterspell", "Island"]);
    const island = within(dialog).getByRole("article", { name: "Island" });
    expect(within(island).getByText("×2")).toBeTruthy();
    await user.click(within(island).getByRole("button", { name: "View details for Island" }));
    expect(within(screen.getByRole("dialog", { name: "Island details" })).getByText(/\(CLU\) #266/)).toBeTruthy();
  });

  it("shows the submitter their own deck and the opponent as not submitted yet on a pending result", async () => {
    renderMatchPage(matchResultEnvelope("pending", [burnDeck]), { matchStatus: "scheduled" });

    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn", "Member: Not submitted yet"]);
    expect(within(deckUsedPanel()).getByRole("button", { name: "Burn" })).toBeTruthy();
    expect(screen.queryByText(/^Member entered/)).toBeNull();
    expect(screen.queryByText("Control")).toBeNull();
    expect(await findOwnEntry("Planeswalker won 2–1")).toBeTruthy();
    // The own entry names its deck, as drawn (#733).
    expect(within(resultPanel()).getByRole("button", { name: "Burn" })).toBeTruthy();
  });

  it("shows a confirmation's deck in the Decks card and the confirmation in how it was decided", async () => {
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, { ...(controlDeck as object), kind: "confirm" }]));

    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn", "Member: Control"]);
    expect(trailLines()).toEqual([
      "Planeswalker entered Planeswalker won 2–1Sun, Jun 7, 4:30 PM EDT",
      "Member confirmed itSun, Jun 7, 4:30 PM EDT"
    ]);
    expectNoDeckLinesInResult();
  });

  it("shows a dispute as Disputed with its note, and offers only the entry to the commissioner", async () => {
    const dispute = {
      ...(controlDeck as object),
      kind: "dispute",
      note: "He conceded game three.",
      winner_user_id: null,
      player_one_game_wins: null,
      player_two_game_wins: null
    };
    renderMatchPage(matchResultEnvelope("disputed", [burnDeck, dispute]), {
      matchStatus: "scheduled",
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      role: "commissioner"
    });

    expect(await screen.findByRole("button", { name: "Resolve with Planeswalker's entry" })).toBeTruthy();
    // A dispute row has no score, so it is never a result to pick.
    expect(screen.queryByRole("button", { name: "Resolve with Member's entry" })).toBeNull();
    const disputeCard = screen.getByText(/^Member disputed ·/).closest(".psl-match-entry") as HTMLElement;
    expect(disputeCard.className).toContain("is-disputed");
    expect(within(disputeCard).getByText("No score")).toBeTruthy();
    expect(within(disputeCard).getByText("He conceded game three.")).toBeTruthy();
    // A commissioner sees both decks in the dispute, as drawn (#733).
    expect(within(disputeCard).getByRole("button", { name: "Control" })).toBeTruthy();
    expect(
      screen.getByText("Commissioners see both decks during a dispute; players see them once it's final.")
    ).toBeTruthy();
    // The navbar's title is the page's one h1; the match and its panels are h2s (#684).
    expect(headingProblems()).toEqual([]);
  });

  it("shows a player their own deck and holds back the opponent's chosen deck in a dispute", async () => {
    // As the API sends it to the other player: no id, name or cards, only that a deck was chosen (AID-400).
    const hiddenControlDeck = {
      ...(controlDeck as Record<string, unknown>),
      season_deck_id: null,
      season_deck_name: null,
      submitted_deck: null
    };
    renderMatchPage(matchResultEnvelope("disputed", [burnDeck, hiddenControlDeck]), { matchStatus: "scheduled" });

    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn", "Member: Shown when the result is confirmed"]);
    expect(within(deckUsedPanel()).queryByRole("button", { name: "Control" })).toBeNull();
    expect(screen.getByText(/^Member entered ·/)).toBeTruthy();
    expect(within(resultPanel()).queryByRole("button", { name: "Control" })).toBeNull();
    expect(
      screen.queryByText("Commissioners see both decks during a dispute; players see them once it's final.")
    ).toBeNull();
  });

  it("shows both decks in the commissioner's dispute view", async () => {
    renderMatchPage(matchResultEnvelope("disputed", [burnDeck, controlDeck]), {
      matchStatus: "scheduled",
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      role: "commissioner"
    });

    expect(await screen.findByRole("button", { name: "Resolve with Member's entry" })).toBeTruthy();
    // Each entry has its deck's link, so the view needs no Decks card (#792).
    expect(within(resultPanel()).getByRole("button", { name: "Burn" })).toBeTruthy();
    expect(within(resultPanel()).getByRole("button", { name: "Control" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
  });

  // The server lets only the season's commissioner or an Admin change a result; every member has results.write (#545),
  // so the routes need matches.write, which a commissioner whose Commissioner role was removed no longer holds (#902).
  it.each([
    { who: "a member with results.write", role: "member", roles: ["user"], permissions: ["results.write"], shown: false },
    { who: "the commissioner", role: "commissioner", roles: ["user"], permissions: ["matches.write"], shown: true },
    {
      who: "the commissioner without matches.write",
      role: "commissioner",
      roles: ["user"],
      permissions: ["results.write"],
      shown: false
    },
    { who: "an Admin", role: "member", roles: ["admin"], permissions: [], shown: true }
  ] as const)("shows the result controls from a Commissioner link only to the commissioner or an Admin: $who", async ({
    role,
    roles,
    permissions,
    shown
  }) => {
    renderMatchPage(matchResultEnvelope("disputed", [burnDeck, controlDeck]), {
      matchStatus: "scheduled",
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      role,
      user: verifiedUserResponse([...roles], null, [...permissions])
    });

    expect(await screen.findByText("A commissioner will decide.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Commissioner" }) !== null).toBe(shown);
    for (const name of ["Resolve with Planeswalker's entry", "Record forfeit", "Reset result", "Cancel match"]) {
      expect(screen.queryByRole("button", { name }) !== null, name).toBe(shown);
    }
  });

  it("shows a dispute to the commissioner without matches.write as to the plain player they are (#902)", async () => {
    // As the API sends it to a disputing player: the opponent's deck held back (AID-400, AID-950).
    const hiddenControlDeck = {
      ...(controlDeck as Record<string, unknown>),
      season_deck_id: null,
      season_deck_name: null,
      submitted_deck: null
    };
    renderMatchPage(matchResultEnvelope("disputed", [burnDeck, hiddenControlDeck]), {
      matchStatus: "scheduled",
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      role: "commissioner",
      user: verifiedUserResponse(["user"], null, ["results.write"])
    });

    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn", "Member: Shown when the result is confirmed"]);
    expect(screen.queryByRole("button", { name: "Control" })).toBeNull();
    expect(
      screen.queryByText("Commissioners see both decks during a dispute; players see them once it's final.")
    ).toBeNull();
  });

  it("keeps the resolve step open with the server's reason when results are locked (#538)", async () => {
    const user = userEvent.setup();
    const locked = "Regular-season results can't change once the playoff bracket is published.";
    renderMatchPage(matchResultEnvelope("disputed", [burnDeck, controlDeck]), {
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      respond: (url) =>
        url.includes("/result/resolve")
          ? Promise.resolve(
              jsonResponse({ error: { code: "regular_season_result_locked", message: locked } }, { status: 422 })
            )
          : undefined,
      role: "commissioner"
    });

    await user.click(await screen.findByRole("button", { name: "Resolve with Planeswalker's entry" }));
    await confirmStep(user, "Resolve result");

    expect(await within(await findStepDialog("Resolve result")).findByText(locked)).toBeTruthy();
    expect(screen.queryByText("The request could not be completed. Please try again.")).toBeNull();
  });

  it.each([
    ["with a player's own deck", [burnDeck]],
    ["recorded without submissions", []]
  ])("says a forfeit has no decks, %s, and shows no Decks card", async (_, submissions) => {
    renderMatchPage(matchResultEnvelope("forfeit", submissions), { matchStatus: "forfeit" });

    expect(await screen.findByText("Recorded as a 2–0 win. No decks for a forfeit.")).toBeTruthy();
    expect(within(resultPanel()).getByText(/wins by forfeit$/)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Burn" })).toBeNull();
  });

  it("shows no decks on a cancelled match", async () => {
    renderMatchPage(matchResultEnvelope("cancelled", [burnDeck]), { matchStatus: "cancelled" });

    expect(await screen.findByText("This match was cancelled with no points awarded.")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Burn" })).toBeNull();
  });

  it("shows No deck submitted for a submission without a deck", async () => {
    renderMatchPage(matchResultEnvelope("confirmed", [deckSubmission("user-1", null), controlDeck]));

    expect(await deckUsedLines()).toEqual(["Planeswalker: No deck submitted", "Member: Control"]);
    expect(within(deckUsedPanel()).getByRole("button", { name: "Control" })).toBeTruthy();
    expectNoDeckLinesInResult();
  });

  it("shows No deck submitted for a player with no submission on a result a manager confirmed", async () => {
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck]));

    // A final result no longer waits for the missing submission.
    expect(await deckUsedLines()).toEqual(["Planeswalker: Burn", "Member: No deck submitted"]);
    expectNoDeckLinesInResult();
  });

  it.each([
    ["before", "2099-06-07T20:00:00Z", "You pick it when you enter the result"],
    ["after", "2026-06-07T20:00:00Z", "Pick it in the result form"]
  ])("tells the player when they pick their deck, with no result %s the match time", async (_when, agreedAt, note) => {
    renderMatchPage(null, { agreedAt, matchStatus: "scheduled" });

    expect(await deckUsedLines()).toEqual([`Planeswalker: ${note}`, "Member: Shown when the result is confirmed"]);
    expect(within(deckUsedPanel()).queryByRole("button")).toBeNull();
    // The old hint shown to everyone is gone; the result form says it (#733).
    expect(screen.queryByText(/If you played a season deck/)).toBeNull();
    expect(screen.queryByText(/Deck used unlocks/)).toBeNull();
  });

  it("shows the Decks notes for a player who cannot see the opponent's pending entry", async () => {
    renderMatchPage(matchResultEnvelope("pending"), { matchStatus: "scheduled" });

    expect(await deckUsedLines()).toEqual([
      "Planeswalker: Pick it in the result form",
      "Member: Shown when the result is confirmed"
    ]);
    expect(within(deckUsedPanel()).queryByRole("button")).toBeNull();
  });

  it("shows a bye as one short card, with no time, result or deck boxes (#733)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockResolvedValueOnce(jsonResponse(seasonEnvelope("member", "active")))
      .mockResolvedValueOnce(jsonResponse(withWeekOneBye(scheduleEnvelope())));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();

    renderAt("/seasons/season-1/matches/match-bye");

    expect(await screen.findByRole("heading", { name: "Draft Fan has a bye" })).toBeTruthy();
    expect(screen.getByText(/No match, time or result this week\./)).toBeTruthy();
    for (const name of ["Decks", "Result", "Match time", "Agree a time"]) {
      expect(screen.queryByRole("region", { name }), name).toBeNull();
    }
    expect(document.getElementById("match-result-heading")).toBeNull();
    // A bye loads no result and no season decks.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("drops the previous match's decks and open pop-up while the next match's result loads", async () => {
    const user = userEvent.setup();
    let goTo: (path: string) => void = () => undefined;
    function NavigationHandle() {
      const navigate = useNavigate();
      goTo = (path) => void navigate(path);
      return null;
    }
    let releaseMatchTwoResult: () => void = () => undefined;
    const matchTwoResultHeld = new Promise<void>((resolve) => {
      releaseMatchTwoResult = resolve;
    });
    // Match 2 is the same two players in week 2; only Member's deck shows in its result.
    const matchTwoResult = matchResultEnvelope("confirmed", [deckSubmission("user-2", "Tempo")]) as {
      result: Record<string, unknown>;
    };
    const responseFor = (url: string): Response | Promise<Response> => {
      if (url.includes("/matches/match-1/result")) {
        return jsonResponse(matchResultEnvelope("confirmed", [burnDeck, controlDeck]));
      }
      if (url.includes("/matches/match-2/result")) {
        return matchTwoResultHeld.then(() =>
          jsonResponse({ result: { ...matchTwoResult.result, id: "result-2", match_id: "match-2" } })
        );
      }
      if (url.includes("/decks/")) {
        return jsonResponse(seasonDecksEnvelope());
      }
      if (url.includes("/schedule")) {
        return jsonResponse(twoWeekScheduleEnvelope());
      }
      if (url.endsWith("/seasons/season-1")) {
        return jsonResponse(seasonEnvelope("member", "active"));
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) => Promise.resolve().then(() => responseFor(url)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    answerStandings();

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-1/matches/match-1"]}>
        <NavigationHandle />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await openDeck(user, "Burn", "Planeswalker's deck: Burn");

    act(() => goTo("/seasons/season-1/matches/match-2"));

    await waitFor(() => expect(document.querySelector(".psl-match-meta")?.textContent).toContain("Week 2"));
    await waitFor(() => {
      expect(fetchMock.mock.calls.map(([url]) => String(url)).some((url) => url.includes("/matches/match-2/result"))).toBe(
        true
      );
    });
    // Match 1's deck must not show, or open, under match 2; the Decks card waits for match 2's result (#780).
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Burn" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    releaseMatchTwoResult();

    expect(await within(await screen.findByRole("region", { name: "Decks" })).findByRole("button", { name: "Tempo" })).toBeTruthy();
    expect(await deckUsedLines()).toEqual(["Planeswalker: No deck submitted", "Member: Tempo"]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // A manager can open a deck while a change to the result is still saving (#492 review).
  async function openDeckWhileManagerActionSaves(
    action: string,
    endpoint: string,
    changedResult: unknown,
    confirmLabel: string = action
  ) {
    const user = userEvent.setup();
    let finishAction: () => void = () => undefined;
    const actionHeld = new Promise<void>((resolve) => {
      finishAction = resolve;
    });
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]), {
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      respond: (url) =>
        url.includes(`/result/${endpoint}`) ? actionHeld.then(() => jsonResponse(changedResult)) : undefined,
      role: "commissioner"
    });

    if (action === "Save corrected result") {
      const winner = await screen.findByRole("group", { name: "Correction winner" });
      await user.click(within(winner).getByRole("radio", { name: /^Planeswalker/ }));
      await user.click(within(screen.getByRole("group", { name: "Correction score" })).getByRole("radio", { name: "2–0" }));
    }
    await user.click(await screen.findByRole("button", { name: action }));
    await confirmStep(user, confirmLabel);
    const { dialog } = await openDeck(user, "Burn", "Planeswalker's deck: Burn");
    finishAction();
    return dialog;
  }

  it("asks before a commissioner records a forfeit, and Cancel sends nothing (#361)", async () => {
    const user = userEvent.setup();
    const sent: string[] = [];
    renderMatchPage(matchResultEnvelope("confirmed", [burnDeck, controlDeck]), {
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      respond: (url) => {
        sent.push(url);
        return undefined;
      },
      role: "commissioner"
    });

    // Nothing is picked at first, so Record forfeit waits for a winner (#738).
    const recordForfeit = await screen.findByRole("button", { name: "Record forfeit" });
    expect((recordForfeit as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Pick who wins the forfeit first.")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Forfeit winner"), "user-1");
    await user.click(recordForfeit);
    const forfeitDialog = await findStepDialog("Record forfeit");
    expect(within(forfeitDialog).getByText("Record a forfeit win for Planeswalker? This can't be undone in the app.")).toBeTruthy();
    expect(within(forfeitDialog).getByRole("button", { name: "Record forfeit" }).className).toContain("is-danger");
    await user.click(within(forfeitDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent.some((url) => url.includes("/result/forfeit"))).toBe(false);
  });

  it("closes the deck pop-up and focuses the Result heading when a cancel takes the deck away", async () => {
    await openDeckWhileManagerActionSaves(
      "Cancel match",
      "cancel",
      matchResultEnvelope("cancelled", [burnDeck, controlDeck])
    );

    expect(await screen.findByText("This match was cancelled with no points awarded.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("match-result-heading")));
  });

  it("closes the deck pop-up and focuses the Result heading when a reset leaves no submissions", async () => {
    await openDeckWhileManagerActionSaves("Reset result", "reset", matchResultEnvelope("pending"));

    expect(await screen.findByText("Result reset.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("match-result-heading")));
  });

  it("keeps the deck pop-up open when a saved change still lists the same deck", async () => {
    const dialog = await openDeckWhileManagerActionSaves(
      "Save corrected result",
      "resolve",
      matchResultEnvelope("confirmed", [burnDeck, controlDeck]),
      "Replace result"
    );

    expect(await screen.findByText("Result resolved.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Planeswalker's deck: Burn" })).toBe(dialog);
  });

  // Nothing is picked at first, so a forfeit needs its winner (#738).
  async function pickForfeitWinner(user: ReturnType<typeof userEvent.setup>) {
    const select = (await screen.findByLabelText("Forfeit winner")) as HTMLSelectElement;
    await user.selectOptions(select, select.options[1].value);
  }

  // A result action changes the match's status on the server; the band's chip shows the one the saved result
  // implies, with no reload (#649, #733).
  it.each([
    {
      action: "Confirm result",
      endpoint: "confirm",
      matchStatus: "scheduled",
      message: "Result confirmed.",
      result: matchResultEnvelope("pending", [memberEntry()]),
      saved: matchResultEnvelope("confirmed", [memberEntry()]),
      shown: "Final",
      step: "Confirm result"
    },
    {
      action: "Record forfeit",
      endpoint: "forfeit",
      matchStatus: "completed",
      message: "Forfeit recorded.",
      result: matchResultEnvelope("confirmed", [burnDeck, controlDeck]),
      saved: matchResultEnvelope("forfeit"),
      shown: "Forfeit",
      step: "Record forfeit"
    },
    {
      action: "Reset result",
      endpoint: "reset",
      matchStatus: "completed",
      message: "Result reset.",
      result: matchResultEnvelope("confirmed", [burnDeck, controlDeck]),
      saved: matchResultEnvelope("pending"),
      shown: "Waiting for a result",
      step: "Reset result"
    },
    {
      action: "Cancel match",
      endpoint: "cancel",
      matchStatus: "completed",
      message: "Match cancelled.",
      result: matchResultEnvelope("confirmed", [burnDeck, controlDeck]),
      saved: matchResultEnvelope("cancelled", [burnDeck, controlDeck]),
      shown: "Cancelled",
      step: "Cancel match"
    }
  ] as const)(
    "shows the match's new status after $step (#649)",
    async ({ action, endpoint, matchStatus, message, result, saved, shown, step }) => {
      const user = userEvent.setup();
      const byManager = endpoint !== "confirm";
      renderMatchPage(result, {
        matchStatus,
        path: byManager ? "/seasons/season-1/matches/match-1?from=commissioner" : undefined,
        respond: (url) => (url.includes(`/result/${endpoint}`) ? Promise.resolve(jsonResponse(saved)) : undefined),
        role: byManager ? "commissioner" : "member"
      });

      if (action === "Record forfeit") {
        await pickForfeitWinner(user);
      }
      await user.click(await screen.findByRole("button", { name: action }));
      expect(matchChip()).not.toBe(shown);
      await confirmStep(user, step);

      await waitFor(() => expect(matchChip()).toBe(shown));
      expect(screen.getByText(message)).toBeTruthy();
    }
  );

  // A linked playoff match is not in the regular schedule; the page builds it from the bracket (#649).
  it.each([
    {
      action: "Record forfeit",
      endpoint: "forfeit",
      message: "Forfeit recorded.",
      saved: matchResultEnvelope("forfeit", [], "match-5"),
      shown: "Forfeit"
    },
    {
      action: "Cancel match",
      endpoint: "cancel",
      message: "Match cancelled.",
      saved: matchResultEnvelope("cancelled", [], "match-5"),
      shown: "Cancelled"
    }
  ] as const)("shows a playoff match's new status after $action (#649)", async ({ action, endpoint, message, saved, shown }) => {
    const user = userEvent.setup();
    renderMatchPage(null, {
      path: "/seasons/season-1/matches/match-5?from=commissioner",
      respond: (url) => {
        if (url.includes(`/matches/match-5/result/${endpoint}`)) {
          return Promise.resolve(jsonResponse(saved));
        }
        if (url.includes("/matches/match-5/result")) {
          return Promise.resolve(noResultResponse());
        }
        if (url.includes("/playoffs")) {
          return Promise.resolve(jsonResponse(playoffBracketEnvelope("published")));
        }
        return url.includes("/participants") ? Promise.resolve(jsonResponse(participantsResponse(false))) : undefined;
      },
      role: "commissioner"
    });

    if (action === "Record forfeit") {
      await pickForfeitWinner(user);
    }
    await user.click(await screen.findByRole("button", { name: action }));
    expect(matchChip()).not.toBe(shown);
    await confirmStep(user, action);

    await waitFor(() => expect(matchChip()).toBe(shown));
    expect(screen.getByText(message)).toBeTruthy();
  });

  it("drops a picked, unsaved agreed day once a result action fixes the time (#649, #737)", async () => {
    const user = userEvent.setup();
    renderMatchPage(null, {
      matchStatus: "scheduled",
      path: "/seasons/season-1/matches/match-1?from=commissioner",
      respond: (url) =>
        url.includes("/result/forfeit") ? Promise.resolve(jsonResponse(matchResultEnvelope("forfeit"))) : undefined,
      role: "commissioner"
    });

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    await user.click(dayButton("Tuesday, June 9"));
    expect(currentUnsavedChanges()).not.toBeNull();
    await pickForfeitWinner(user);
    await user.click(screen.getByRole("button", { name: "Record forfeit" }));
    await confirmStep(user, "Record forfeit");

    await waitFor(() => expect(matchChip()).toBe("Forfeit"));
    // The time is fixed now, so the date being typed is gone and leaving doesn't warn about it.
    expect(screen.queryByRole("radiogroup", { name: "Day" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change time" })).toBeNull();
    await waitFor(() => expect(currentUnsavedChanges()).toBeNull());
  });

  it("keeps the next match's status when the last match's result saves after leaving it (#649)", async () => {
    const user = userEvent.setup();
    let goTo: (path: string) => void = () => undefined;
    function NavigationHandle() {
      const navigate = useNavigate();
      goTo = (path) => void navigate(path);
      return null;
    }
    let releaseConfirm: () => void = () => undefined;
    const confirmHeld = new Promise<void>((resolve) => {
      releaseConfirm = resolve;
    });
    // The late confirm's body read is its last step that isn't a microtask, so the test can wait for it.
    const lateConfirm = jsonResponse(matchResultEnvelope("confirmed", [memberEntry()]));
    const readLateConfirm = lateConfirm.json.bind(lateConfirm);
    let markLateConfirmRead: () => void = () => undefined;
    const lateConfirmRead = new Promise<void>((resolve) => {
      markLateConfirmRead = resolve;
    });
    lateConfirm.json = () =>
      readLateConfirm().then((body: unknown) => {
        markLateConfirmRead();
        return body;
      });
    // Match 2 has started too, so its participant can enter a result.
    const schedule = twoWeekScheduleEnvelope() as { schedule: { matches: Record<string, unknown>[] } };
    schedule.schedule.matches[1].agreed_match_time_at = "2026-06-07T21:00:00Z";
    const responseFor = (url: string): Response | Promise<Response> => {
      if (url.includes("/matches/match-1/result/confirm")) {
        return confirmHeld.then(() => lateConfirm);
      }
      if (url.includes("/matches/match-1/result")) {
        return jsonResponse(matchResultEnvelope("pending", [memberEntry()]));
      }
      if (url.includes("/matches/match-2/result")) {
        return noResultResponse();
      }
      if (url.includes("/decks/")) {
        return jsonResponse(seasonDecksEnvelope());
      }
      if (url.includes("/schedule")) {
        return jsonResponse(schedule);
      }
      if (url.endsWith("/seasons/season-1")) {
        return jsonResponse(seasonEnvelope("member", "active"));
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) => Promise.resolve().then(() => responseFor(url))) as unknown as typeof fetch;
    answerStandings();

    render(
      <MemoryDataRouter initialEntries={["/seasons/season-1/matches/match-1"]}>
        <NavigationHandle />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await user.click(await screen.findByRole("button", { name: "Confirm result" }));
    await confirmStep(user, "Confirm result");

    act(() => goTo("/seasons/season-1/matches/match-2"));
    expect(await screen.findByRole("button", { name: "Submit result" })).toBeTruthy();
    expect(matchChip()).toBe("Waiting for a result");

    // Match 1's confirm finishes only now, under match 2.
    await act(async () => {
      releaseConfirm();
      await lateConfirmRead;
      // The rest of the save (normalizing, the panel's callback) is microtasks, all done before this timer runs.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(matchChip()).toBe("Waiting for a result");
    expect(screen.getByRole("button", { name: "Submit result" })).toBeTruthy();
  });
});

describe("season page player pictures", () => {
  const pictureUrl = (userId: string) =>
    `/api/v1/seasons/season-1/members/${userId}/avatar?v=0f1e2d3c4b5a6978`;
  // Planeswalker (1st) and Draft Fan (the week-one bye) have pictures; Member has none.
  const pictured = new Set(["user-1", "user-3"]);

  function withPicture(player: Record<string, unknown> | null): Record<string, unknown> | null {
    if (!player) {
      return null;
    }
    const id = player.id as string;
    return { ...player, avatar_url: pictured.has(id) ? pictureUrl(id) : null };
  }

  function renderSeasonPageWithPictures() {
    const { schedule } = withWeekOneBye(scheduleEnvelope()) as {
      schedule: Record<string, unknown> & { matches: Array<Record<string, unknown>> };
    };
    const { standings } = standingsEnvelope() as { standings: Array<Record<string, unknown>> };
    const responseFor = (url: string): unknown => {
      if (url.includes("/card-pool/breakdown")) {
        return poolBreakdownEnvelope({ "user-1": 3, "user-2": 4, "user-3": 3 });
      }
      if (url.includes("/standings")) {
        return {
          standings: standings.map((row) => ({
            ...row,
            member: withPicture(row.member as Record<string, unknown>)
          }))
        };
      }
      if (url.includes("/schedule")) {
        return {
          schedule: {
            ...schedule,
            matches: schedule.matches.map((match) => ({
              ...match,
              player_one: withPicture(match.player_one as Record<string, unknown> | null),
              player_two: withPicture(match.player_two as Record<string, unknown> | null),
              bye_player: withPicture(match.bye_player as Record<string, unknown> | null)
            }))
          }
        };
      }
      if (url.includes("/playoffs")) {
        return playoffBracketEnvelope("published");
      }
      if (url.endsWith("/seasons/season-1")) {
        return seasonEnvelope("member", "scheduled");
      }
      throw new Error(`Unexpected request: ${url}`);
    };
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse())
      .mockImplementation((url: string) =>
        Promise.resolve().then(() => jsonResponse(responseFor(url)))
      ) as unknown as typeof fetch;
    renderAt("/seasons/season-1");
  }

  function pictureSource(container: HTMLElement, name: string): string | null {
    return within(container)
      .getByRole("img", { name: `${name} profile picture` })
      .querySelector("img")
      ?.getAttribute("src") ?? null;
  }

  it("shows each weekly match player's picture, or their initials without one, with the rank badge beside it", async () => {
    renderSeasonPageWithPictures();

    const board = await screen.findByLabelText("Week 1 pairings");
    const match = within(board).getByRole("article", { name: "Match 1: Planeswalker vs Member" });
    const bye = within(board).getByRole("article", { name: "Bye: Draft Fan" });

    expect(pictureSource(match, "Planeswalker")).toBe(pictureUrl("user-1"));
    expect(pictureSource(match, "Member")).toMatch(/^data:image\/svg\+xml/);
    expect(pictureSource(bye, "Draft Fan")).toBe(pictureUrl("user-3"));
    // The rank sits between the picture and the name (#683): never over the picture or the name.
    for (const [name, rank] of [["Planeswalker", "#1"], ["Member", "#2"]]) {
      const picture = within(match).getByRole("img", { name: `${name} profile picture` });
      expect(within(picture).queryByText(rank)).toBeNull();
      expect(picture.nextElementSibling?.textContent).toBe(rank);
      expect(picture.nextElementSibling?.className).toBe("psl-season-match-rank psl-text-long");
    }
  });

  it("shows a player's initials when their picture fails to load (#683)", async () => {
    renderSeasonPageWithPictures();

    const board = await screen.findByLabelText("Week 1 pairings");
    const match = within(board).getByRole("article", { name: "Match 1: Planeswalker vs Member" });
    const leaderRow = within(screen.getByRole("table", { name: "Current standings" })).getAllByRole("row")[1];
    for (const container of [match, leaderRow]) {
      fireEvent.error(
        within(container).getByRole("img", { name: "Planeswalker profile picture" }).querySelector("img") as HTMLElement
      );
    }

    for (const container of [match, leaderRow]) {
      const source = pictureSource(container, "Planeswalker") ?? "";
      expect(source).toMatch(/^data:image\/svg\+xml/);
      expect(decodeURIComponent(source)).toContain("PL");
    }
  });

  it("shows each player's picture in the standings, where the leader card used to show the 1st-place player's", async () => {
    renderSeasonPageWithPictures();

    await screen.findByLabelText("Week 1 pairings");
    const [, leaderRow, secondRow] = within(screen.getByRole("table", { name: "Current standings" })).getAllByRole("row");

    expect(pictureSource(leaderRow, "Planeswalker")).toBe(pictureUrl("user-1"));
    expect(pictureSource(secondRow, "Member")).toMatch(/^data:image\/svg\+xml/);
    expect(document.querySelector(".psl-playoff-leader-sidebar")).toBeNull();
  });
});

describe("season page redesign (#704)", () => {
  // The Weekly Add card's count, drawn in parts: the week, the bold numbers and "used" (#785).
  async function waitForWeeklyAddUsed(card: HTMLElement, text: string): Promise<void> {
    await waitFor(() => {
      expect(card.querySelector(".psl-season-weekly-add-used")?.textContent).toBe(text);
    });
  }

  it("titles the top bar Season and names the season once, in the header band with its facts, stage and rules", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { level: 1 }).textContent).toBe("Season");
    expect(screen.getAllByText("Friday Sealed")).toHaveLength(1);
    expect(within(band).getByRole("heading", { level: 2, name: "Friday Sealed" })).toBeTruthy();
    expect(within(band).getByRole("img", { name: "Friday Sealed season symbol" }).textContent).toBe("FDN");
    expect(within(band).getByText("Foundations · 2 players · Jun 6 – Aug 29, playoffs from Sep 5")).toBeTruthy();
    expect(within(band).getByText("Regular season · Week 1 of 2")).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Week" })).toBeTruthy();
    expect(within(band).getByRole("button", { name: "Season rules" })).toBeTruthy();
    // One week picker for the page (#693), and no leader card.
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(document.querySelector(".psl-playoff-leader-sidebar")).toBeNull();
    expect(headingProblems()).toEqual([]);
  });

  it("drives the standings, the matches and the card pools from the one week picker (#693)", async () => {
    // Monday of Week 2.
    vi.setSystemTime(new Date("2026-06-15T16:00:00Z"));
    const fetchMock = seasonPageFetch({ standings: weekTwoStandingsEnvelope() });
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/standings?week=1")) {
        return jsonResponse(standingsEnvelope());
      }
      return seasonPageResponse(url, twoWeekScheduleEnvelope());
    });
    const requests = (part: string) => fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes(part));

    renderAt("/seasons/season-1");

    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    expect(seasonWeekValue()).toBe("round-2");
    expect(within(band).getByText("Jun 13 – Jun 19")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Week 2 matches" })).toBeTruthy();
    expect(within(screen.getByRole("table", { name: "Current standings" })).getByText("2-0")).toBeTruthy();
    expect((within(band).getByRole("button", { name: "Next week" }) as HTMLButtonElement).disabled).toBe(true);

    await userEvent.click(within(band).getByRole("button", { name: "Previous week" }));

    expect(seasonWeekValue()).toBe("round-1");
    expect(within(band).getByText("Jun 6 – Jun 12")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Week 1 matches" })).toBeTruthy();
    expect(await within(screen.getByRole("table", { name: "Current standings" })).findByText("1-0")).toBeTruthy();
    await waitFor(() => {
      expect(requests("/card-pool/breakdown")).toEqual([
        "/api/v1/seasons/season-1/card-pool/breakdown?week=2",
        "/api/v1/seasons/season-1/card-pool/breakdown?week=1"
      ]);
    });
    expect(requests("/standings?week=")).toEqual(["/api/v1/seasons/season-1/standings?week=1"]);
    expect((within(band).getByRole("button", { name: "Previous week" }) as HTMLButtonElement).disabled).toBe(true);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Week" }), "round-2");

    expect(screen.getByRole("region", { name: "Week 2 matches" })).toBeTruthy();
    expect(await within(screen.getByRole("table", { name: "Current standings" })).findByText("2-0")).toBeTruthy();
  });

  it("shows one players table with Standings and Card pools, text left and numbers right, the leader and the viewer marked (#693)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const players = await screen.findByRole("region", { name: "Players" });
    expect(within(players).getByRole("button", { name: "Standings" }).getAttribute("aria-pressed")).toBe("true");
    expect(within(players).getByRole("button", { name: "Card pools" }).getAttribute("aria-pressed")).toBe("false");
    // A pressed-button group at the mockup's .seg2 size: 28px buttons with 13px text (#784).
    for (const name of ["Standings", "Card pools"]) {
      const toggle = within(players).getByRole("button", { name });
      expect(toggle.parentElement?.getAttribute("role"), name).toBe("group");
      expect(browserCascadedValue(toggle, ["min-block-size", "min-height"]), name).toBe("1.75rem");
      expect(browserCascadedValue(toggle, ["height", "block-size"]), name).toBeUndefined();
      expect(browserCascadedValue(toggle, ["font-size", "font"]), name).toBe("0.8125rem");
      expect(browserCascadedValue(toggle, ["padding", "padding-top", "padding-block"]), name).toBe("0 0.6875rem");
    }
    const standings = within(players).getByRole("table", { name: "Current standings" });
    expect(columnNames(standings)).toEqual(["Rank", "Player", "Record", "Games won", "Points", "Power ranking"]);
    const [, leaderRow, memberRow] = within(standings).getAllByRole("row");
    // The leader is marked in the table, in place of today's leader card; the viewer's row is marked too.
    expect(within(leaderRow).getByText("Leader")).toBeTruthy();
    expect(within(memberRow).queryByText("Leader")).toBeNull();
    expect(within(leaderRow).getByText("You")).toBeTruthy();
    expect(leaderRow.className).toContain("is-viewer");
    // Other players' names open their pool and look like links; the viewer's own name is plain text.
    expect(within(leaderRow).queryByRole("button")).toBeNull();
    const memberName = within(memberRow).getByRole("button", { name: "View Member's card pool" });
    expect(cascadedValue(memberName, "text-decoration-line")).toBe("underline");
    // The rank sits centered in its narrow column, as the mockup draws it.
    const [rankCell, ...cells] = within(memberRow).getAllByRole("cell");
    expect(cascadedValue(rankCell, "text-align")).toBe("center");
    for (const cell of cells) {
      const isText = cell.contains(memberName);
      expect(cascadedValue(cell, "text-align"), cell.textContent ?? "").toBe(isText ? "left" : "right");
    }
    expect(within(players).getByText("Click a player's name to see their card pool.")).toBeTruthy();

    await userEvent.click(within(players).getByRole("button", { name: "Card pools" }));

    expect(within(players).queryByRole("table", { name: "Current standings" })).toBeNull();
    const pools = within(players).getByRole("table", { name: "Pool rarity breakdown" });
    expect(columnNames(pools)).toEqual(["Player", "Packs", "Common", "Uncommon", "Rare", "Mythic", "Total"]);
    const [, ownPoolRow, memberPoolRow] = within(pools).getAllByRole("row");
    expect(within(ownPoolRow).getByText("You")).toBeTruthy();
    expect(within(memberPoolRow).getByRole("button", { name: "View Member's card pool" })).toBeTruthy();
    expect(cascadedValue(within(memberPoolRow).getAllByRole("cell").at(-1) as HTMLElement, "text-align")).toBe("right");
  });

  it("shows each week's matches as compact rows with the seat, the time, a status and today's Match details rule", async () => {
    const schedule = withWeekOneBye(twoWeekScheduleEnvelope()) as {
      schedule: Record<string, unknown> & { matches: Array<Record<string, unknown>> };
    };
    seasonPageFetch({ schedule });

    renderAt("/seasons/season-1");

    const matches = await screen.findByRole("region", { name: "Week 1 matches" });
    expect(within(matches).getByText("Jun 6 – Jun 12 · 0 of 1 played")).toBeTruthy();
    const ownMatch = within(matches).getByRole("article", { name: "Match 1: Planeswalker vs Member" });
    expect(ownMatch.className).toContain("is-viewer");
    expect(within(ownMatch).getByText("Main Table")).toBeTruthy();
    expect(within(ownMatch).getByText("Not played")).toBeTruthy();
    expect(within(ownMatch).getByText("You")).toBeTruthy();
    expect(within(ownMatch).getByText("#1")).toBeTruthy();
    expect(within(ownMatch).getByRole("link", { name: "Match details for Planeswalker vs Member" })).toBeTruthy();
    const bye = within(matches).getByRole("article", { name: "Bye: Draft Fan" });
    expect(within(bye).getAllByText("Bye").length).toBeGreaterThan(0);
    expect(within(bye).getByText("No opponent seated")).toBeTruthy();
    expect(within(bye).queryByRole("link")).toBeNull();
    // Nothing in the row sits over a name: the status and Match details take their own grid cell (#677).
    const details = within(ownMatch).getByRole("link", { name: "Match details for Planeswalker vs Member" });
    expect(cascadedValue(details, "position")).not.toBe("absolute");
    expect(cascadedValue(details.parentElement as HTMLElement, "position")).not.toBe("absolute");
  });

  it("shows a member their week: their match, the Weekly Add, their standing and My season pool and decks (#680)", async () => {
    const fetchMock = seasonPageFetch();
    const paths: string[] = [];

    renderAt("/seasons/season-1", (path) => paths.push(path));

    const yourWeek = await screen.findByRole("region", { name: "Your week" });
    const match = within(yourWeek).getByRole("article", { name: "Your match this week" });
    expect(within(match).getByRole("button", { name: "View Member's card pool" })).toBeTruthy();
    expect(within(match).getByText("#2 · 0-1")).toBeTruthy();
    expect(within(match).getByText(/^Main Table · /)).toBeTruthy();
    expect(within(match).getByText("Not played")).toBeTruthy();
    expect(within(match).getByRole("link", { name: "Match details for Planeswalker vs Member" }).getAttribute("href")).toBe(
      "/seasons/season-1/matches/match-1"
    );

    const weeklyAdd = within(yourWeek).getByRole("article", { name: "Weekly Add" });
    await waitForWeeklyAddUsed(weeklyAdd, "This week 5 of 14 used");
    expect(within(weeklyAdd).getByText("Open until your next match starts")).toBeTruthy();
    // The season page keeps its Weekly Add button; only Home's card link reads Open Weekly Add (#783).
    expect(within(weeklyAdd).getByRole("button", { name: "Weekly Add" }).className).toBe("button is-primary");

    const standing = within(yourWeek).getByRole("article", { name: "Your standing" });
    expect(within(standing).getByText("1st")).toBeTruthy();
    expect(within(standing).getByText("of 2")).toBeTruthy();
    expect(within(standing).getByText("1-0")).toBeTruthy();
    expect(within(standing).getByText("5")).toBeTruthy();

    const cards = within(yourWeek).getByRole("article", { name: "Your season cards" });
    expect(await within(cards).findByText("3 cards")).toBeTruthy();
    expect(await within(cards).findByText("1 deck")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/seasons/season-1/decks/user-1", expect.anything());

    await userEvent.click(within(cards).getByRole("button", { name: /^My season pool/ }));

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/seasons/season-1/season-vault-deck-builder?open=pool");
    });
  });

  // The Weekly Add status, from the server's answer for stored week 2 (Week 1), with these changes.
  function weeklyAddStatusWith(allowance: Record<string, unknown>, items: unknown[] = []): unknown {
    const envelope = weeklyAddStatusEnvelope() as {
      submission: Record<string, unknown> & { allowance: Record<string, unknown> };
    };
    return {
      submission: { ...envelope.submission, items, allowance: { ...envelope.submission.allowance, ...allowance } }
    };
  }

  it("loads the Weekly Add card again when the page regains focus, after a result entered elsewhere opened a week (#704)", async () => {
    // No week open yet: the player's first result is still to come.
    const answers: { season: unknown; submission: unknown } = {
      season: seasonWith({}),
      submission: weeklyAddStatusWith({ submitted_cards: 0, open_weeks: [], locked_weeks: [] })
    };
    const fetchMock = seasonPageFetch(answers);
    const user = userEvent.setup();

    renderAt("/seasons/season-1");

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    await waitForWeeklyAddUsed(weeklyAdd, "This week 0 of 14 used");
    expect(within(weeklyAdd).getByRole("button", { name: "Weekly Add" }).getAttribute("aria-disabled")).toBe("true");
    expect(within(weeklyAdd).queryByText("Open until your next match starts")).toBeNull();

    // A result entered on the match page opens stored week 3, Week 2; no Weekly Add was saved, so no news comes.
    answers.submission = weeklyAddStatusWith({
      week_number: 3,
      submitted_cards: 5,
      open_weeks: [{ week_number: 3, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 5 }]
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitForWeeklyAddUsed(weeklyAdd, "Week 2: 5 of 14 used");
    expect(within(weeklyAdd).getByText("Open until your next match starts")).toBeTruthy();
    const button = within(weeklyAdd).getByRole("button", { name: "Weekly Add" });
    expect(button.getAttribute("aria-disabled")).toBe("false");
    expect(
      fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("/weekly-submission")).at(-1)
    ).toBe("/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=3");

    await user.click(button);

    expect(window.open).toHaveBeenCalledWith(
      "/window/seasons/season-1/weekly-add?week=3",
      expect.anything(),
      expect.anything()
    );
  });

  it("keeps a newer focus refresh's Weekly Add card when an older one answers last (#951)", async () => {
    const answers: { season: unknown; submission: unknown } = {
      season: seasonWith({}),
      submission: weeklyAddStatusWith({ submitted_cards: 0, open_weeks: [], locked_weeks: [] })
    };
    seasonPageFetch(answers);

    renderAt("/seasons/season-1");
    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    await waitForWeeklyAddUsed(weeklyAdd, "This week 0 of 14 used");
    const refreshes = holdAnswers((url) => url.includes("/weekly-submission"));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(refreshes).toHaveLength(2));
    const [older, newer] = refreshes;

    // Meanwhile the player saved 3 cards in another browser: only the newer refresh saw them.
    await newer.land(jsonResponse(weeklyAddStatusWith({ submitted_cards: 3, open_weeks: [], locked_weeks: [] })));
    await waitForWeeklyAddUsed(weeklyAdd, "This week 3 of 14 used");
    await older.land(jsonResponse(weeklyAddStatusWith({ submitted_cards: 0, open_weeks: [], locked_weeks: [] })));

    await waitForWeeklyAddUsed(weeklyAdd, "This week 3 of 14 used");
    expect(refreshes).toHaveLength(2);
  });

  it("keeps an open Weekly Add's week and unsaved picks when the page regains focus (#704)", async () => {
    const [poolItem] = (cardPoolEnvelope() as { pool: { items: Array<{ card: unknown }> } }).pool.items;
    const twoHunters = [{ card: poolItem.card, finish: "nonfoil", quantity: 2 }];
    const answers: { season: unknown; submission: unknown } = {
      season: seasonWith({}),
      submission: weeklyAddStatusWith({ submitted_cards: 2, remaining_cards: 12 }, twoHunters)
    };
    const fetchMock = seasonPageFetch(answers);
    const user = userEvent.setup();

    renderAt("/seasons/season-1");

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    await waitForWeeklyAddUsed(weeklyAdd, "This week 2 of 14 used");
    // The browser blocks the window, so it opens here.
    await user.click(within(weeklyAdd).getByRole("button", { name: "Weekly Add" }));
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(await within(dialog).findByText("5 of 84")).toBeTruthy();
    const picks = await within(dialog).findByRole("list", { name: "Weekly Add picks" });
    fireEvent.click(within(picks).getByRole("button", { name: /^Remove one Helpful Hunter/ }));
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
    expect(within(dialog).getByText("4 of 84")).toBeTruthy();

    // Back on the page: the server's allowance now, and the picks as the player left them.
    answers.submission = weeklyAddStatusWith(
      { submitted_cards: 2, remaining_cards: 12, season_submitted_cards: 7, season_remaining_cards: 77 },
      twoHunters
    );
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    // The season's meter: the 7 saved, less the card just taken out.
    expect(await within(dialog).findByText("6 of 84")).toBeTruthy();
    // The page's own reload, with the season (#942), lands too: its pools load again after it.
    await waitFor(() => expect(callsTo(fetchMock, POOL_BREAKDOWN_URL)).toBe(2), RELOAD_WAIT);
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
  });

  // A withdrawn result takes its week away; a match that starts locks it (#702).
  describe("an edited Weekly Add whose week closes", () => {
    const weekOpen = (week_number: number) => ({
      closes_at: null,
      closes_with: "next_match",
      eligible: true,
      submitted_cards: 2,
      week_number
    });

    // `beforeRender` can hold back the page's own requests.
    async function editedWeekly(edit: RegExp, beforeRender: () => void = () => undefined) {
      const [poolItem] = (cardPoolEnvelope() as { pool: { items: Array<{ card: unknown }> } }).pool.items;
      const twoHunters = [{ card: poolItem.card, finish: "nonfoil", quantity: 2 }];
      const answers: { season: unknown; submission: unknown } = { season: seasonWith({}), submission: undefined };
      const refreshWith = (allowance: Record<string, unknown>) => {
        answers.submission = weeklyAddStatusWith({ submitted_cards: 2, remaining_cards: 0, ...allowance }, twoHunters);
      };
      refreshWith({ open_weeks: [weekOpen(2)] });
      const fetchMock = seasonPageFetch(answers);
      beforeRender();
      const user = userEvent.setup();
      renderAt("/seasons/season-1");
      const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
      await waitForWeeklyAddUsed(weeklyAdd, "This week 2 of 14 used");
      await user.click(within(weeklyAdd).getByRole("button", { name: "Weekly Add" }));
      const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
      const picks = await within(dialog).findByRole("list", { name: "Weekly Add picks" });
      fireEvent.click(within(picks).getByRole("button", { name: edit }));
      return {
        answers,
        dialog,
        fetchMock,
        refresh: (allowance: Record<string, unknown>) => {
          refreshWith(allowance);
          act(() => {
            window.dispatchEvent(new Event("focus"));
          });
        },
        user,
        week: () => within(dialog).getByRole("combobox", { name: "Week" }) as HTMLSelectElement
      };
    }

    it("still names a week that is no longer open, takes no changes to it, and keeps the picks for when it opens again", async () => {
      const { dialog, refresh, user, week } = await editedWeekly(/^Remove one Helpful Hunter/);

      refresh({ open_weeks: [weekOpen(1)], locked_weeks: [] });

      expect(
        await within(dialog).findByText(
          "Your changes to these picks aren't saved, because Week 1 is no longer open. Switching weeks drops them."
        )
      ).toBeTruthy();
      expect(week().selectedOptions[0]?.textContent).toBe("Week 1 (not open)");
      expect([...week().options].map((option) => option.value)).toEqual(["1", "2"]);
      expect(within(dialog).queryByRole("list", { name: "Weekly Add picks" })).toBeNull();
      expect(within(dialog).getByRole("listitem").textContent).toMatch(/^1 × Helpful Hunter/);
      expect(within(dialog).getByRole("button", { name: "Import" })).toHaveProperty("disabled", true);
      expect(within(dialog).getByRole("button", { name: /^Save Weekly Add/ })).toHaveProperty("disabled", true);

      // The result is entered again.
      refresh({ open_weeks: [weekOpen(1), weekOpen(2)], locked_weeks: [] });
      expect(await within(dialog).findByRole("list", { name: "Weekly Add picks" })).toBeTruthy();
      expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
      expect(within(dialog).queryByText(/no longer open/)).toBeNull();

      refresh({ open_weeks: [weekOpen(1)], locked_weeks: [] });
      expect(await within(dialog).findByText(/no longer open/)).toBeTruthy();
      await user.selectOptions(week(), "1");
      expect(await findStepDialog("Switch without saving")).toBeTruthy();
    });

    it("doesn't ask to remove cards from a week that locked over its limit", async () => {
      const { dialog, refresh, week } = await editedWeekly(/^Add one Helpful Hunter/);
      expect(within(dialog).getByText(/^Too many cards selected/)).toBeTruthy();

      refresh({ open_weeks: [], locked_weeks: [{ submitted_cards: 2, week_number: 2 }] });

      expect(
        await within(dialog).findByText(
          "Your changes to these picks aren't saved, because Week 1 is no longer open. Switching weeks drops them."
        )
      ).toBeTruthy();
      expect(within(dialog).queryByText(/^Too many cards selected/)).toBeNull();
      expect(week().selectedOptions[0]?.textContent).toBe("Week 1 (locked)");
      expect(within(dialog).getByRole("listitem").textContent).toMatch(/^3 × Helpful Hunter/);
    });

    const LOCKED = { open_weeks: [], locked_weeks: [{ submitted_cards: 2, week_number: 2 }] };
    const WITHDRAWN = { open_weeks: [weekOpen(1)], locked_weeks: [] };
    const NOT_SAVED = "Your changes to these picks aren't saved, because Week 1 is no longer open. Switching weeks drops them.";

    // Answers the import preview with one card that fits, and saves as `onSave` says; every other request goes to the page's.
    function answerEdits(onSave: () => Promise<Response> = () => Promise.resolve(jsonResponse({}, { status: 409 }))) {
      const pageFetch = globalThis.fetch;
      const saves: unknown[] = [];
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "PUT") {
          saves.push(init.body);
          return onSave();
        }
        if (String(input).includes("/imports/preview")) {
          return Promise.resolve(jsonResponse(oneCardPreview()));
        }
        return pageFetch(input, init);
      }) as typeof fetch;
      return saves;
    }

    function oneCardPreview() {
      return {
        preview: {
          status: "ready",
          destination: "season_weekly_add",
          source_format: "text",
          filename: null,
          provider_hint: null,
          worksheets: [],
          selected_worksheet: null,
          total_rows: 1,
          counts: { exact: 1, inferred: 0, ambiguous: 0, unresolved: 0, unsupported: 0, parse_error: 0 },
          rows: [
            {
              line_number: 1,
              status: "exact",
              issue: null,
              source_text: "1 Grizzly Bears",
              quantity: 1,
              card_name: "Grizzly Bears",
              section: "collection",
              set_code: null,
              collector_number: null,
              scryfall_id: null,
              finish_hint: null,
              source_metadata: {},
              printing: {
                id: "card-2",
                name: "Grizzly Bears",
                collector_number: "1",
                rarity: "common",
                finishes: ["nonfoil"],
                set: { id: "set-1", code: "fdn", name: "Foundations", released_at: null }
              },
              candidate_set: null,
              candidate_count: 0
            }
          ],
          candidate_sets: []
        }
      };
    }

    type Edited = Awaited<ReturnType<typeof editedWeekly>>;
    const OPEN_STEPS: Array<{ confirm: string; open: (edited: Edited) => Promise<void> }> = [
      {
        confirm: "Remove pick",
        open: ({ dialog, user }) =>
          user.click(within(dialog).getByRole("button", { name: "Remove Helpful Hunter from Weekly Add" }))
      },
      {
        confirm: "Save Weekly Add",
        open: ({ dialog, user }) => user.click(within(dialog).getByRole("button", { name: /^Save Weekly Add/ }))
      },
      {
        confirm: "Add to Weekly Add",
        open: async ({ dialog, user }) => {
          await user.click(within(dialog).getByRole("button", { name: "Import" }));
          const wizard = await screen.findByRole("dialog", { name: "Import cards" });
          await user.type(within(wizard).getByRole("textbox", { name: "Card list" }), "1 Grizzly Bears");
          await user.click(within(wizard).getByRole("button", { name: "Preview import" }));
          await user.click(await within(wizard).findByRole("button", { name: "Continue" }));
        }
      }
    ];

    it.each(
      OPEN_STEPS.flatMap((step) => [
        { ...step, closed: LOCKED, how: "locks" },
        { ...step, closed: WITHDRAWN, how: "is withdrawn" }
      ])
    )("closes an open $confirm step when its week $how, changing and sending nothing", async ({ closed, confirm, open }) => {
      const edited = await editedWeekly(/^Remove one Helpful Hunter/);
      const saves = answerEdits();
      await open(edited);
      expect(await findStepDialog(confirm)).not.toBe(edited.dialog);

      edited.refresh(closed);

      expect(await within(edited.dialog).findByText(NOT_SAVED)).toBeTruthy();
      expect(screen.getAllByRole("dialog")).toEqual([edited.dialog]);
      // The button that opened the step is gone or disabled, so the Weekly Add itself has the focus.
      expect(document.activeElement).toBe(edited.dialog);
      expect(within(edited.dialog).getByRole("listitem").textContent).toMatch(/^1 × Helpful Hunter/);
      expect(screen.queryByText(/Save Weekly Add to keep this/)).toBeNull();

      // The week opens again: the picks as the player left them, and no step.
      edited.refresh({ open_weeks: [weekOpen(2)], locked_weeks: [] });
      expect(await within(edited.dialog).findByRole("list", { name: "Weekly Add picks" })).toBeTruthy();
      expect(within(edited.dialog).getByText(/^1 card · /)).toBeTruthy();
      expect(screen.getAllByRole("dialog")).toEqual([edited.dialog]);
      expect(saves).toEqual([]);
    });

    it("closes a save refused while its week closed, instead of offering it again", async () => {
      const { dialog, refresh, user } = await editedWeekly(/^Remove one Helpful Hunter/);
      let refuse: () => void = () => undefined;
      const saves = answerEdits(
        () => new Promise((resolve) => (refuse = () => resolve(jsonResponse({}, { status: 409 }))))
      );
      await user.click(within(dialog).getByRole("button", { name: /^Save Weekly Add/ }));
      await confirmStep(user, "Save Weekly Add");

      refresh(LOCKED);
      expect(await within(dialog).findByText(NOT_SAVED)).toBeTruthy();
      // Already sent, so it stays up until the server answers.
      expect(screen.getAllByRole("dialog")).toHaveLength(2);
      await act(async () => refuse());

      await waitFor(() => expect(screen.getAllByRole("dialog")).toEqual([dialog]));
      expect(within(dialog).getByRole("listitem").textContent).toMatch(/^1 × Helpful Hunter/);
      expect(saves).toHaveLength(1);
    });

    it.each([
      { answered: true, name: "started after the save and answered first", startsFirst: false },
      { answered: false, name: "started after the save and is still out", startsFirst: false },
      { answered: true, name: "started before the save and answered first", startsFirst: true },
      { answered: false, name: "started before the save and is still out", startsFirst: true }
    ])("keeps the week locked when a save lands late and the refresh that saw the lock $name", async ({ answered, startsFirst }) => {
      const { answers, dialog, refresh, user } = await editedWeekly(/^Remove one Helpful Hunter/);
      const [poolItem] = (cardPoolEnvelope() as { pool: { items: Array<{ card: unknown }> } }).pool.items;
      const oneHunter = [{ card: poolItem.card, finish: "nonfoil", quantity: 1 }];
      // The save went through before the deadline, so its answer still lists the week as open.
      const saved = weeklyAddStatusWith(
        { submitted_cards: 1, remaining_cards: 13, open_weeks: [weekOpen(2)], locked_weeks: [] },
        oneHunter
      ) as { submission: Record<string, unknown> };
      let land: () => void = () => undefined;
      answerEdits(
        () =>
          new Promise((resolve) => {
            land = () => resolve(jsonResponse({ submission: { ...saved.submission, deck_changes: [] } }));
          })
      );
      const pageFetch = globalThis.fetch;
      // Every read of the Weekly Add waits: the refresh, then the one after the save.
      const reads: Array<() => void> = [];
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
        String(input).includes("/weekly-submission") && init?.method !== "PUT"
          ? new Promise<Response>((resolve) => reads.push(() => resolve(pageFetch(input, init))))
          : pageFetch(input, init)) as typeof fetch;
      await user.click(within(dialog).getByRole("button", { name: /^Save Weekly Add/ }));
      if (startsFirst) {
        refresh(LOCKED);
      }
      await confirmStep(user, "Save Weekly Add");
      if (!startsFirst) {
        refresh(LOCKED);
      }
      expect(reads).toHaveLength(1);
      if (answered) {
        await act(async () => reads[0]?.());
        expect(await within(dialog).findByText(NOT_SAVED)).toBeTruthy();
      }
      answers.submission = weeklyAddStatusWith({ submitted_cards: 1, remaining_cards: 13, ...LOCKED }, oneHunter);
      await act(async () => land());
      await waitFor(() => expect(screen.queryAllByRole("dialog")).toEqual([]));
      expect(reads).toHaveLength(2);
      // A lock already shown stays without the second read; one that wasn't comes with it.
      if (!answered) {
        await act(async () => reads[1]?.());
      }
      expect(screen.getByText(/^Weekly Add saved: 1 of 14 cards/)).toBeTruthy();

      const card = screen.getByRole("article", { name: "Weekly Add" });
      await user.click(within(card).getByRole("button", { name: "Weekly Add" }));
      const reopened = await screen.findByRole("dialog", { name: "Weekly Add" });
      expect((await within(reopened).findByRole("listitem")).textContent).toMatch(/^1 × Helpful Hunter/);
      expect(within(reopened).queryByRole("button", { name: "Import" })).toBeNull();
      expect(within(reopened).queryByRole("button", { name: /^Save Weekly Add/ })).toBeNull();
    });

    it("keeps asking before another week drops the picks when their week closes", async () => {
      const { dialog, refresh, user, week } = await editedWeekly(/^Remove one Helpful Hunter/);
      refresh({ open_weeks: [weekOpen(1), weekOpen(2)], locked_weeks: [] });
      await waitFor(() => expect(week().options).toHaveLength(2));
      await user.selectOptions(week(), "1");
      const step = await findStepDialog("Switch without saving");

      refresh(WITHDRAWN);

      expect(await within(dialog).findByText(NOT_SAVED)).toBeTruthy();
      expect(step.isConnected).toBe(true);
      await confirmStep(user, "Switch without saving");
      await waitFor(() => expect(week().value).toBe("1"));
    });

    it.each([
      { answer: { status: "completed" }, name: "says the season is over when it ended meanwhile", text: "Locked: the season is over" },
      { answer: {}, name: "says the next match started while the season goes on", text: "Locked: your next match has started" },
      { answer: null, name: "gives no reason when the season can't be read", text: "Locked" }
    ])("$name, for a week that locks while it is shown", async ({ answer, text }) => {
      const { dialog, refresh } = await editedWeekly(/^Remove one Helpful Hunter/);
      const pageFetch = globalThis.fetch;
      let answerSeason: () => void = () => undefined;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith("/seasons/season-1")
          ? new Promise<Response>((resolve) => {
              answerSeason = () =>
                resolve(answer ? jsonResponse(seasonWith(answer)) : jsonResponse({}, { status: 500 }));
            })
          : pageFetch(input, init)) as typeof fetch;

      refresh(LOCKED);

      // No reason until the season says whether it is over.
      expect(await within(dialog).findByText("Locked")).toBeTruthy();
      await act(async () => answerSeason());
      expect(await within(dialog).findByText(text)).toBeTruthy();
    });

    it.each([
      {
        isOver: true,
        name: "the season's end",
        newer: () => jsonResponse(seasonWith({ status: "completed" })),
        stage: "Completed",
        text: "Locked: the season is over"
      },
      {
        isOver: false,
        name: "no reason after a failed read",
        newer: () => jsonResponse({}, { status: 500 }),
        stage: /^Regular season/,
        text: "Locked"
      }
    ])("keeps $name when the season's first answer comes last", async ({ isOver, newer, stage, text }) => {
      // Each phase's first season read is the page's, answered at once as the phase says: its first load, then its
      // reload as the focus lands (#942), which is sent before the lock read waits for the allowance. The Weekly Add's
      // own reads wait: its first load, then the one for the lock.
      let pageAnswer: (() => Response) | null = () => jsonResponse(seasonWith({}));
      const reads: Array<(response: Response) => void> = [];
      const { dialog, refresh, week } = await editedWeekly(/^Remove one Helpful Hunter/, () => {
        const pageFetch = globalThis.fetch;
        globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
          if (!String(input).endsWith("/seasons/season-1")) {
            return pageFetch(input, init);
          }
          const answer = pageAnswer;
          pageAnswer = null;
          return answer ? Promise.resolve(answer()) : new Promise<Response>((resolve) => reads.push(resolve));
        }) as typeof fetch;
      });
      expect(reads).toHaveLength(1);
      // The page and the Weekly Add's read for the lock hear the same news.
      pageAnswer = newer;
      refresh(LOCKED);
      // The lock shows, and its read is out; a page that heard the season is over gives the reason already.
      await waitFor(() => expect(reads).toHaveLength(2));
      expect(
        await within(dialog).findByText(isOver ? "Locked: the season is over" : "Locked", undefined, RELOAD_WAIT)
      ).toBeTruthy();
      expect(pageAnswer).toBeNull();

      await act(async () => reads[1]?.(newer()));
      expect(await within(dialog).findByText(text)).toBeTruthy();
      await act(async () => reads[0]?.(jsonResponse(seasonWith({}))));

      expect(within(dialog).getByText(text)).toBeTruthy();
      expect(within(dialog).queryByText("Locked: your next match has started")).toBeNull();
      // The page shows the season's stage, and the Weekly Add stays as the player left it: its week, their changed
      // picks and the note that they aren't saved, with no way to save them (#942).
      expect(within(screen.getByRole("region", { name: "Friday Sealed" })).getByText(stage)).toBeTruthy();
      expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
      expect(week().selectedOptions[0]?.textContent).toBe("Week 1 (locked)");
      expect(within(dialog).getByRole("listitem").textContent).toMatch(/^1 × Helpful Hunter/);
      expect(within(dialog).getByText(NOT_SAVED)).toBeTruthy();
      expect(within(dialog).queryByRole("button", { name: /^Save Weekly Add/ })).toBeNull();

      // Once closed, a finished season's page shows no Weekly Add.
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull());
      expect(screen.queryByRole("article", { name: "Weekly Add" }) === null).toBe(isOver);
    });

    it.each([
      { isOver: true, name: "locks it at once when the page hears the season is over", season: { status: "completed" } },
      { isOver: false, name: "keeps it editable while the season goes on", season: {} }
    ])("$name, while the Weekly Add's own read is out and after it fails (#942)", async ({ isOver, season }) => {
      const { answers, dialog, fetchMock, user, week } = await editedWeekly(/^Remove one Helpful Hunter/);
      const saves = answerEdits();
      await user.click(within(dialog).getByRole("button", { name: /^Save Weekly Add/ }));
      const step = await findStepDialog("Save Weekly Add");
      const reads = holdAnswers((url, init) => url.includes("/weekly-submission") && init?.method !== "PUT");

      answers.season = seasonWith(season);
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
      // The page's reload has landed: its pools load again after it.
      await waitFor(() => expect(callsTo(fetchMock, POOL_BREAKDOWN_URL)).toBe(2), RELOAD_WAIT);
      expect(reads).toHaveLength(1);
      // A step not yet confirmed goes with the editor the season's end locked.
      expect(step.isConnected).toBe(!isOver);
      if (!isOver) {
        await user.click(within(step).getByRole("button", { name: "Cancel" }));
      }

      const expectEditor = () => {
        expect(screen.getAllByRole("dialog")).toEqual([dialog]);
        expect(week().value).toBe("2");
        if (isOver) {
          expect(within(dialog).getByText("Locked: the season is over")).toBeTruthy();
          expect(week().selectedOptions[0]?.textContent).toBe("Week 1 (locked)");
          expect(within(dialog).getByRole("listitem").textContent).toMatch(/^1 × Helpful Hunter/);
          expect(within(dialog).getByText(NOT_SAVED)).toBeTruthy();
          expect(within(dialog).getByRole("button", { name: "Close" })).toBeTruthy();
          expect(within(dialog).queryByRole("list", { name: "Weekly Add picks" })).toBeNull();
          expect(within(dialog).queryByRole("button", { name: "Import" })).toBeNull();
          expect(within(dialog).queryByRole("button", { name: /^Save Weekly Add/ })).toBeNull();
        } else {
          expect(within(dialog).getByRole("list", { name: "Weekly Add picks" })).toBeTruthy();
          expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
          expect(within(dialog).queryByText(NOT_SAVED)).toBeNull();
          expect(within(dialog).getByRole("button", { name: "Import" })).toHaveProperty("disabled", false);
          expect(within(dialog).getByRole("button", { name: /^Save Weekly Add/ })).toHaveProperty("disabled", false);
        }
      };
      expectEditor();
      await reads[0].land(jsonResponse({}, { status: 500 }));
      expectEditor();
      expect(saves).toEqual([]);
    });

    // A cancelled match kept the week from opening: at the season's end the server lists only the weeks that opened.
    it("keeps a week neither list has, locked, when the page hears the season is over (#942)", async () => {
      const { answers, dialog, fetchMock, refresh, user, week } = await editedWeekly(/^Remove one Helpful Hunter/);
      const saves = answerEdits();

      answers.season = seasonWith({ status: "completed" });
      refresh({ open_weeks: [], locked_weeks: [{ submitted_cards: 0, week_number: 1 }] });
      await waitFor(() => expect(callsTo(fetchMock, POOL_BREAKDOWN_URL)).toBe(2), RELOAD_WAIT);
      await waitFor(() =>
        expect([...week().options].map((option) => option.textContent)).toEqual([
          "Pre-Week 1 (locked)",
          "Week 1 (locked)"
        ])
      );

      expect(week().value).toBe("2");
      expect(within(dialog).getByText("Locked: the season is over")).toBeTruthy();
      expect(within(dialog).getByRole("listitem").textContent).toMatch(/^1 × Helpful Hunter/);
      expect(within(dialog).getByText(NOT_SAVED)).toBeTruthy();
      expect(within(dialog).queryByRole("button", { name: /^Save Weekly Add/ })).toBeNull();
      await user.selectOptions(week(), "1");
      expect(await findStepDialog("Switch without saving")).toBeTruthy();
      expect(week().value).toBe("2");
      expect(saves).toEqual([]);
    });
  });

  it("keeps a Weekly Add opened and edited while a focus refresh is out, on its week, when a newer week opens (#704)", async () => {
    const [poolItem] = (cardPoolEnvelope() as { pool: { items: Array<{ card: unknown }> } }).pool.items;
    const twoHunters = [{ card: poolItem.card, finish: "nonfoil", quantity: 2 }];
    const weekTwoOpen = { week_number: 2, closes_at: null, closes_with: "next_match", eligible: true, submitted_cards: 2 };
    const answers: { season: unknown; submission: unknown } = {
      season: seasonWith({}),
      submission: weeklyAddStatusWith({ submitted_cards: 2, remaining_cards: 12, open_weeks: [weekTwoOpen] }, twoHunters)
    };
    const fetchMock = seasonPageFetch(answers);
    // The next Weekly Add status load waits until the test lets it answer; saves are kept to read.
    let holdNextStatus = false;
    let releaseStatus: () => void = () => undefined;
    const savedBodies: unknown[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const isStatus = String(input).includes("/weekly-submission");
      if (isStatus && init?.method === "PUT") {
        savedBodies.push(JSON.parse(String(init.body)));
      }
      if (holdNextStatus && isStatus && (init?.method ?? "GET") === "GET") {
        holdNextStatus = false;
        return new Promise<Response>((resolve) => {
          releaseStatus = () => resolve(fetchMock(input));
        });
      }
      return fetchMock(input);
    }) as typeof fetch;
    const user = userEvent.setup();

    renderAt("/seasons/season-1");

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    await waitForWeeklyAddUsed(weeklyAdd, "This week 2 of 14 used");
    // Back on the page with the Weekly Add shut: its refresh is out.
    holdNextStatus = true;
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(holdNextStatus).toBe(false));
    // Meanwhile the player opens it here, as on a phone or with windows blocked, and changes a quantity.
    await user.click(within(weeklyAdd).getByRole("button", { name: "Weekly Add" }));
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    const picks = await within(dialog).findByRole("list", { name: "Weekly Add picks" });
    fireEvent.click(within(picks).getByRole("button", { name: /^Remove one Helpful Hunter/ }));
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();

    // The refresh answers with this week still open and a newer one (a catch-up week) open too.
    answers.submission = weeklyAddStatusWith(
      {
        submitted_cards: 2,
        remaining_cards: 12,
        season_submitted_cards: 7,
        season_remaining_cards: 77,
        open_weeks: [weekTwoOpen, { ...weekTwoOpen, week_number: 3, submitted_cards: 0 }]
      },
      twoHunters
    );
    await act(async () => {
      releaseStatus();
    });

    // The dialog keeps its week and the edit, with the allowance as the server has it now.
    expect(await within(dialog).findByText("6 of 84")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
    expect(within(picks).getByLabelText(/^1 selected Helpful Hunter/)).toBeTruthy();
    expect(within(dialog).getByText(/^1 card · /)).toBeTruthy();
    // Its save goes to the week it was opened on.
    await user.click(within(dialog).getByRole("button", { name: /^Save Weekly Add · / }));
    const step = await findStepDialog("Save Weekly Add");
    expect(within(step).getByText("Save Weekly Add for Week 1? 1 of 14 cards.")).toBeTruthy();
    await confirmStep(user, "Save Weekly Add");
    await waitFor(() => {
      expect(savedBodies).toEqual([expect.objectContaining({ week_number: 2 })]);
    });
  });

  it("clears the Weekly Add card's error once a focus refresh loads its week (#704)", async () => {
    const answers = { season: seasonWith({}) };
    const fetchMock = seasonPageFetch(answers);
    // The Weekly Add status fails to load until the page comes back.
    let failStatus = true;
    const statusRequests: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (String(input).includes("/weekly-submission")) {
        statusRequests.push(String(input));
        if (failStatus) {
          return Promise.reject(new TypeError("Failed to fetch"));
        }
      }
      return fetchMock(input);
    }) as typeof fetch;

    renderAt("/seasons/season-1");

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    // The season's own week, stored week 2, is the one that failed.
    await waitFor(() => {
      expect(statusRequests.at(-1)).toBe("/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=2");
    });
    expect(await within(weeklyAdd).findByText("Weekly Add status is unavailable.")).toBeTruthy();
    const requestsBefore = statusRequests.length;
    failStatus = false;

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    await waitForWeeklyAddUsed(weeklyAdd, "This week 5 of 14 used");
    expect(within(weeklyAdd).queryByText("Weekly Add status is unavailable.")).toBeNull();
    // One refresh of the same week, not a fresh load of another.
    expect(statusRequests.slice(requestsBefore)).toEqual([
      "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=2"
    ]);
  });

  it("shows someone outside the season neither Your week nor My season pool and decks, and loads neither (#680)", async () => {
    // Member leads these standings.
    const fetchMock = seasonPageFetch({ season: seasonWith({}, null), standings: weekTwoStandingsEnvelope() });

    renderAt("/seasons/season-1");

    await screen.findByRole("region", { name: "Players" });
    expect(screen.queryByRole("region", { name: "Your week" })).toBeNull();
    expect(screen.queryByRole("button", { name: /My season pool/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /My season decks/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Season Pool|Season Decks/ })).toBeNull();
    // The leader's pool is still a click away from the table.
    const leaderRow = within(screen.getByRole("table", { name: "Current standings" })).getAllByRole("row")[1];
    expect(within(leaderRow).getByText("Leader")).toBeTruthy();
    expect(within(leaderRow).getByRole("button", { name: "View Member's card pool" })).toBeTruthy();
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes("/weekly-submission") || url.includes("/decks/"))).toBe(false);
  });

  it("shows the published bracket in a Playoffs panel that links to the playoff page (#705)", async () => {
    seasonPageFetch({ bracket: playoffBracketEnvelope("published"), season: seasonWith({ lifecycle_phase: "playoffs" }) });

    renderAt("/seasons/season-1");

    const playoffs = await screen.findByRole("region", { name: "Playoffs" });
    expect(within(playoffs).getByRole("link", { name: "Open playoff page" }).getAttribute("href")).toBe(
      "/seasons/season-1/playoffs/bracket-1"
    );
    // The round by its name, the players by their seeds, and the match a click away (#785).
    expect(within(playoffs).getByRole("heading", { name: "Final" })).toBeTruthy();
    expect(within(playoffs).getByText("#1 Planeswalker")).toBeTruthy();
    expect(
      within(playoffs).getByRole("link", { name: "Open playoff match Planeswalker vs Member" }).getAttribute("href")
    ).toBe("/seasons/season-1/matches/match-5");
    expect(screen.getByText("Playoffs · Final")).toBeTruthy();
    // The week picker, players table and matches stay below.
    expect(screen.getByRole("combobox", { name: "Week" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Players" })).toBeTruthy();
    expect(headingProblems()).toEqual([]);
  });

  it.each([
    ["no bracket", null],
    ["only a draft bracket", playoffBracketEnvelope("draft")]
  ])("says the playoff bracket isn't published yet during the playoffs with %s (#705)", async (_name, bracket) => {
    seasonPageFetch({ bracket, season: seasonWith({ lifecycle_phase: "playoffs" }) });

    renderAt("/seasons/season-1");

    const playoffs = await screen.findByRole("region", { name: "Playoffs" });
    expect(within(playoffs).getByText("No published playoff bracket yet.")).toBeTruthy();
    expect(within(playoffs).queryByRole("link")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Friday Sealed" })).getByText("Playoffs")).toBeTruthy();
  });

  it("shows no Playoffs panel in the regular season (#705)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    await screen.findByRole("region", { name: "Players" });
    expect(screen.queryByRole("region", { name: "Playoffs" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open playoff page" })).toBeNull();
  });

  it("marks a completed season and names its champion, with the playoff page a click away", async () => {
    seasonPageFetch({
      bracket: playoffBracketEnvelope("finalized"),
      season: seasonWith({ lifecycle_phase: "archive_ready", status: "completed" })
    });

    renderAt("/seasons/season-1");

    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    expect(within(band).getByText("Completed")).toBeTruthy();
    expect(within(band).getByText("Jun 6 – Sep 12 · 2 players")).toBeTruthy();
    const champion = screen.getByRole("region", { name: "Champion" });
    expect(within(champion).getByText("Planeswalker")).toBeTruthy();
    expect(within(champion).getByText("1-0 in the regular season")).toBeTruthy();
    expect(within(champion).getByRole("link", { name: "Open playoff page" }).getAttribute("href")).toBe(
      "/seasons/season-1/playoffs/bracket-1"
    );
    expect(screen.getByRole("combobox", { name: "Week" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Players" })).toBeTruthy();
  });

  it("shows the catch-up banner under the header band", async () => {
    seasonPageFetch({ season: seasonWith({ in_catch_up: true }) });

    renderAt("/seasons/season-1");

    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    const banner = screen.getByText(
      "This season is in catch-up. Enter past weeks, results and Weekly Adds, then finish catch-up."
    );
    expect(band.nextElementSibling).toBe(banner);
  });

  it("stacks a phone's match rows and pins its tables' player column, with a cue that they scroll (#677)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const matches = await screen.findByRole("region", { name: "Week 1 matches" });
    const row = within(matches).getByRole("article", { name: "Match 1: Planeswalker vs Member" });
    // On phones the status and Match details take the row's second line, under the players.
    const result = within(row).getByText("Not played").parentElement as HTMLElement;
    expect(cascadedValue(result, "grid-column", [], PHONE_VIEWPORT)).toBe("2 / -1");
    const standings = screen.getByRole("table", { name: "Current standings" });
    const playerCell = within(standings).getAllByRole("row")[2].querySelector(".psl-season-player-cell") as HTMLElement;
    expect(cascadedValue(playerCell, "position", [], PHONE_VIEWPORT)).toBe("sticky");
    expect(cascadedValue(playerCell, "left", [], PHONE_VIEWPORT)).toBe("0");
    // One fade rule for the Season page's tables and the Profile's scrolling rows (#707).
    const fade =
      cssRules().find((rule) => rule.selector.split(/,\s*/).includes(".psl-season-table-wrap::after"))?.body ?? "";
    expect(fade).toContain("linear-gradient(90deg, transparent, var(--psl-surface))");
    expect(fade).toContain("pointer-events: none;");
    // The wide table scrolls inside its wrapper: neither the wrapper nor the panel's column grows to fit it.
    const wrapper = standings.closest(".psl-season-table-wrap") as HTMLElement;
    expect(cascadedValue(wrapper, "min-width")).toBe("0");
    expect(cascadedValue(wrapper.parentElement as HTMLElement, "grid-template-columns")).toBe("minmax(0, 1fr)");
  });

  it("puts the key number second on a phone and says the table scrolls (#677)", async () => {
    onPhone();
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const players = await screen.findByRole("region", { name: "Players" });
    expect(columnNames(within(players).getByRole("table", { name: "Current standings" }))).toEqual([
      "Rank",
      "Player",
      "Record",
      "Points",
      "Games won",
      "Power ranking"
    ]);
    expect(within(players).getByText("Swipe the table for more columns")).toBeTruthy();

    await showCardPools();

    expect(columnNames(within(players).getByRole("table", { name: "Pool rarity breakdown" }))).toEqual([
      "Rank",
      "Player",
      "Packs",
      "Total",
      "Common",
      "Uncommon",
      "Rare",
      "Mythic"
    ]);
  });

  it("takes every color of the new season page from the theme, so it reads in both themes", () => {
    const seasonRules = cssRules().filter((rule) =>
      /\.psl-season-(band|emblem|stage|week-picker|your-week|card|panel|toggle|table|player-cell|leader|you|match|seat|status|champion|kicker|meter|playoffs)/.test(
        rule.selector
      )
    );
    expect(seasonRules.length).toBeGreaterThan(10);
    for (const rule of seasonRules) {
      expect(rule.body, rule.selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });
});

// #785: the Season page as its approved mockup, frames 1 to 4, 1:1 (D-215). The numbers are the audit's items.
describe("Season page as its mockup (#785)", () => {
  // Week 1 with a row for every state a week can show, the viewer's own match first and the bye last.
  function everyMatchState(): unknown {
    const { schedule } = withWeekOneBye(twoWeekScheduleEnvelope()) as {
      schedule: Record<string, unknown> & { matches: Array<Record<string, unknown>> };
    };
    const [own] = schedule.matches;
    const match = (number: number, fields: Record<string, unknown>) => ({
      ...own,
      id: `state-${number}`,
      is_main_table: false,
      player_one: { id: "user-3", username: "draft-fan", display_name: "Draft Fan" },
      ...fields
    });
    const result = (status: string) => ({
      status,
      winner_user_id: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      display_text: ""
    });
    return {
      schedule: {
        ...schedule,
        matches: [
          ...schedule.matches,
          match(1, {
            result_summary: { ...result("confirmed"), winner_user_id: "user-2", player_one_game_wins: 1, player_two_game_wins: 2 }
          }),
          match(2, { result_summary: result("entered") }),
          match(3, { result_summary: result("dispute") }),
          match(4, { result_summary: result("forfeit"), status: "forfeit" }),
          match(5, { result_summary: result("cancelled"), status: "cancelled" }),
          match(6, { agreed_match_date: null, agreed_match_time_at: null, player_two: null })
        ]
      }
    };
  }

  function darkTheme(): string {
    return cssRules().find((rule) => rule.selector === ':root,\n:root[data-psl-theme="dark"]')?.body ?? "";
  }

  it("draws the header band in one row: its emblem, title, facts, stage, week picker and rules (1 to 7)", async () => {
    seasonPageFetch({
      season: seasonWith({
        additional_selected_sets: [
          { id: "set-2", code: "dft", name: "Draft Favorites" },
          { id: "set-3", code: "cmd", name: "Commander Classics" }
        ]
      })
    });

    renderAt("/seasons/season-1");

    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    expect(wrongLooks(band, [["padding", "0.875rem 1.125rem"], ["flex-wrap", "nowrap"], ["gap", "0.75rem 1rem"]])).toEqual([]);
    const emblem = within(band).getByRole("img", { name: "Friday Sealed season symbol" });
    expect(
      wrongLooks(emblem, [
        ["width", "52px"],
        [["background", "background-color"], "var(--psl-emblem-bg)"],
        ["color", "var(--psl-emblem-text)"],
        ["letter-spacing", "0.04em"],
        ["font-size", "0.9375rem"]
      ])
    ).toEqual([]);
    // The same dark seal in both themes: its colors are named once, for Home's emblem too.
    expect(darkTheme()).toContain("--psl-emblem-bg: radial-gradient(circle at 30% 30%, #3a2a14, #120d08);");
    expect(darkTheme()).toContain("--psl-emblem-text: #dfbd79;");

    const title = within(band).getByRole("heading", { level: 2, name: "Friday Sealed" });
    expect(wrongLooks(title, [["letter-spacing", "0.03em"], ["font-size", "1.5rem"], ["line-height", undefined]])).toEqual([]);
    expect(inheritedValue(title, "line-height")).toBe("normal");
    expect(wrongLooks(title.parentElement, [["gap", "3px"], ["flex", "0 1 auto"]])).toEqual([]);
    const facts = part(band, ".psl-season-band-facts");
    expect(wrongLooks(facts, [["font-size", "0.84375rem"], ["color", "var(--psl-text-muted)"]])).toEqual([]);
    // No comma before the last set's "and"; a phone's facts are shorter (37), and so is its stage (38).
    expect(shown(facts)).toEqual([
      "Foundations, Draft Favorites and Commander Classics · 2 players · Jun 6 – Aug 29, playoffs from Sep 5",
      "2 players · Jun 6 – Aug 29"
    ]);
    expect(shown(part(band, ".psl-season-stage"))).toEqual(["Regular season · Week 1 of 2", "Week 1 of 2"]);

    // The week picker: 32 by 34 steps around one 34px field with the week and its dates inside.
    for (const name of ["Previous week", "Next week"]) {
      const step = within(band).getByRole("button", { name });
      expect(
        wrongLooks(step, [["width", "2rem"], [["min-block-size", "min-height"], "2.125rem"], ["padding", "0"]]),
        name
      ).toEqual([]);
      expect(step.querySelector("svg"), name).not.toBeNull();
    }
    const select = within(band).getByRole("combobox", { name: "Week" });
    const field = select.parentElement as HTMLElement;
    expect(field.parentElement?.children).toHaveLength(3);
    expect(
      wrongLooks(field, [
        ["height", "2.125rem"],
        ["padding", "0 0.625rem"],
        ["gap", "0.5rem"],
        ["font-size", "0.875rem"],
        ["border", "1px solid var(--border-color)"],
        ["background", "var(--field-bg)"]
      ])
    ).toEqual([]);
    const [weekName, weekDates] = field.children;
    expect([weekName.textContent, weekDates.textContent]).toEqual(["Week 1", "Jun 6 – Jun 12"]);
    expect(wrongLooks(weekName, [["font-weight", "600"]])).toEqual([]);
    expect(wrongLooks(weekDates, [["font-size", "0.75rem"], ["color", "var(--psl-text-muted)"]])).toEqual([]);
    // The browser's own list covers the field unseen, so a click anywhere opens it and the field shows its focus.
    expect(wrongLooks(select, [["position", "absolute"], ["opacity", "0"], ["width", "100%"], ["height", "100%"]])).toEqual([]);
    expect(
      cssRules().find((rule) => rule.selector === ".psl-season-week-picker-field:has(select:focus-visible)")?.body
    ).toContain("outline: 2px solid var(--focus-ring);");

    const rules = within(band).getByRole("button", { name: "Season rules" });
    expect(rules.className).toBe("button");
    expect(shown(rules)).toEqual(["Season rules", "Rules"]);
  });

  it("moves the week with the steps and the list, with the new week's name and dates in the field", async () => {
    seasonPageFetch();
    const user = userEvent.setup();

    renderAt("/seasons/season-1");

    const select = await screen.findByRole("combobox", { name: "Week" });
    const field = select.parentElement as HTMLElement;
    await user.click(screen.getByRole("button", { name: "Next week" }));
    expect(shownText(field, DESKTOP_VIEWPORT)).toContain("Week 2Jun 13 – Jun 19");
    expect((screen.getByRole("button", { name: "Next week" }) as HTMLButtonElement).disabled).toBe(true);
    await user.selectOptions(select, "round-1");
    expect(shownText(field, DESKTOP_VIEWPORT)).toContain("Week 1Jun 6 – Jun 12");
    expect((screen.getByRole("button", { name: "Previous week" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("stacks a phone's band: the emblem beside the title, the stage, then the week picker and Rules in one row (36, 39)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    const phone = (selector: string, wanted: Look[]) => wrongLooks(part(band, selector), wanted, PHONE_VIEWPORT);
    expect(wrongLooks(band, [["flex-wrap", "wrap"], ["gap", "0.625rem"], ["padding", "0.75rem"]], PHONE_VIEWPORT)).toEqual([]);
    expect(phone(".psl-season-emblem", [["width", "42px"], ["height", "42px"], ["font-size", "0.8125rem"]])).toEqual([]);
    // The title takes the rest of the emblem's row, so a long one never drops below it.
    expect(phone(".psl-season-band-title", [["flex", "1 1 0"], ["min-width", "calc(100% - 52px)"]])).toEqual([]);
    expect(phone(".psl-season-band-name", [["font-size", "1.1875rem"]])).toEqual([]);
    // Only a screen narrower than the mockup's drops Rules under the picker.
    expect(phone(".psl-season-band-actions", [["width", "100%"], ["flex-wrap", "wrap"], ["gap", "0.25rem"]])).toEqual([]);
    expect(phone(".psl-season-week-picker", [["flex", "1 1 auto"]])).toEqual([]);
    expect(phone(".psl-season-week-picker-field", [["flex", "1 1 auto"]])).toEqual([]);
  });

  it("draws Your week's cards in the mockup's sizes, with a Match details button and the Weekly Add at its right (8 to 17)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const yourWeek = await screen.findByRole("region", { name: "Your week" });
    expect(
      wrongLooks(yourWeek, [
        ["grid-template-columns", "minmax(0, 1.35fr) minmax(0, 1.15fr) minmax(0, 0.8fr) minmax(0, 1fr)"],
        ["gap", "0.75rem"]
      ])
    ).toEqual([]);
    const card = (name: string) => within(yourWeek).getByRole("article", { name });
    for (const name of ["Your match this week", "Weekly Add", "Your standing", "Your season cards"]) {
      expect(wrongLooks(card(name), [["padding", "0.75rem 0.875rem"], ["gap", "0.5rem"], ["border-radius", "12px"]]), name).toEqual([]);
      const label = within(card(name)).getByRole("heading", { level: 3, name });
      expect(
        wrongLooks(label, [
          ["font-size", "var(--psl-label-size)"],
          ["font-weight", "400"],
          ["color", "var(--psl-gold)"],
          ["letter-spacing", "var(--psl-label-tracking)"]
        ]),
        name
      ).toEqual([]);
    }

    const match = card("Your match this week");
    expect(
      wrongLooks(match, [
        ["border-color", "var(--psl-gold)"],
        ["background", "linear-gradient(135deg, var(--psl-chip-gold-bg), var(--psl-panel-bg) 55%)"]
      ])
    ).toEqual([]);
    const opponent = part(match, ".psl-season-card-big");
    expect(wrongLooks(opponent, [["font-size", "1.0625rem"], ["font-weight", "600"], ["gap", "0.5rem"]])).toEqual([]);
    expect(
      wrongLooks(within(opponent).getByRole("img", { name: "Member profile picture" }), [
        ["width", "30px"],
        ["height", "30px"],
        [["border", "border-width"], undefined]
      ])
    ).toEqual([]);
    // The opponent's place and record follow their name; a phone's card leaves them out (40).
    expect(shown(opponent)).toEqual(["vsMember#2 · 0-1", "vsMember"]);
    expect(
      wrongLooks(part(opponent, ".psl-season-card-record"), [
        ["font-size", "0.8125rem"],
        ["font-weight", "500"],
        ["color", "var(--psl-text-muted)"]
      ])
    ).toEqual([]);
    const seating = part(match, ".psl-season-card-sub");
    expect(wrongLooks(seating, [["font-size", "0.8125rem"]])).toEqual([]);
    expect(shown(seating)).toEqual([
      "Main Table · Sun, Jun 7 · 4:00 PM EDT",
      "Main Table · Sun, Jun 7 · 4:00 PM EDT · Not played"
    ]);
    // A button here; the schedule's rows keep the text link.
    const details = within(match).getByRole("link", { name: "Match details for Planeswalker vs Member" });
    expect(details.className).toBe("button");
    expect(details.textContent).toBe("Match details");
    expect(details.getAttribute("href")).toBe("/seasons/season-1/matches/match-1");
    expect(wrongLooks(details, [["flex", undefined]])).toEqual([]);
    expect(wrongLooks(details, [["flex", "1 1 auto"]], PHONE_VIEWPORT)).toEqual([]);
    const row = within(screen.getByRole("region", { name: "Week 1 matches" })).getByRole("link", {
      name: "Match details for Planeswalker vs Member"
    });
    expect(row.className).toBe("psl-card-go-link");
    expect(row.textContent).toBe("Match details ›");

    const weeklyAdd = card("Weekly Add");
    await waitFor(() => {
      expect(weeklyAdd.querySelector(".psl-season-weekly-add-used")).not.toBeNull();
    });
    const used = part(weeklyAdd, ".psl-season-weekly-add-used");
    expect(shown(used)).toEqual(["This week 5 of 14 used", "5 of 14 used"]);
    expect(wrongLooks(used, [["font-size", "0.8125rem"], ["color", "var(--psl-text-muted)"]])).toEqual([]);
    expect(part(used, "b").textContent).toBe("5 of 14");
    expect(wrongLooks(part(used, "b"), [["font-weight", "600"], ["color", "var(--psl-text-strong)"]])).toEqual([]);
    expect(
      wrongLooks(part(weeklyAdd, ".psl-season-meter"), [
        ["height", "0.375rem"],
        ["border-radius", "4px"],
        ["background", "var(--surface-overlay)"]
      ])
    ).toEqual([]);
    const add = within(weeklyAdd).getByRole("button", { name: "Weekly Add" });
    expect(add.className).toBe("button is-primary");
    expect(wrongLooks(add.parentElement, [["justify-content", "flex-end"], ["margin-top", "auto"]])).toEqual([]);

    const place = part(card("Your standing"), ".psl-season-card-stats div");
    expect(wrongLooks(place.querySelector("b"), [["font-size", "1.25rem"], ["font-weight", "600"]])).toEqual([]);
    expect(
      wrongLooks(place.querySelector("span"), [
        ["font-size", "var(--psl-label-size)"],
        ["font-weight", "inherit"],
        ["letter-spacing", undefined],
        ["color", "var(--psl-text-muted)"]
      ])
    ).toEqual([]);

    const pool = await within(card("Your season cards")).findByRole("button", { name: "My season pool 3 cards" });
    expect(wrongLooks(pool, [["justify-content", "space-between"]])).toEqual([]);
    expect(
      wrongLooks(pool.querySelector("small"), [
        ["font-family", "var(--psl-font-ui)"],
        ["font-size", "0.8333em"],
        ["font-weight", "500"],
        ["color", "var(--psl-text-muted)"]
      ])
    ).toEqual([]);
  });

  it("names the Weekly Add's week when it isn't the season's current one, on a phone too (14)", async () => {
    const { submission } = weeklyAddStatusEnvelope() as {
      submission: Record<string, unknown> & { allowance: Record<string, unknown> };
    };
    // Stored week 3, Week 2, open while the season is in Week 1.
    seasonPageFetch({ submission: { submission: { ...submission, allowance: { ...submission.allowance, week_number: 3 } } } });

    renderAt("/seasons/season-1");

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    await waitFor(() => {
      expect(weeklyAdd.querySelector(".psl-season-weekly-add-used")).not.toBeNull();
    });
    expect(shown(part(weeklyAdd, ".psl-season-weekly-add-used"))).toEqual(["Week 2: 5 of 14 used", "Week 2: 5 of 14 used"]);
  });

  it("makes a phone's Your week compact: one line and a wide button, the count beside its label, two buttons in a row (40 to 43)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const yourWeek = await screen.findByRole("region", { name: "Your week" });
    const card = (name: string) => within(yourWeek).getByRole("article", { name });
    const phoneText = (name: string) => shownText(card(name), PHONE_VIEWPORT);
    await within(card("Your season cards")).findByText("1 deck");
    await within(card("Weekly Add")).findByText("Open until your next match starts");
    expect(wrongLooks(yourWeek, [["grid-template-columns", "minmax(0, 1fr)"], ["gap", "0.625rem"]], PHONE_VIEWPORT)).toEqual([]);
    expect(phoneText("Your match this week")).toBe(
      "Your match this weekvsMemberMain Table · Sun, Jun 7 · 4:00 PM EDT · Not playedMatch details"
    );
    expect(phoneText("Weekly Add")).toBe("Weekly Add5 of 14 usedOpen until your next match startsWeekly Add");
    expect(
      wrongLooks(card("Weekly Add"), [["display", "grid"], ["grid-template-columns", "minmax(0, 1fr) auto"]], PHONE_VIEWPORT)
    ).toEqual([]);
    expect(wrongLooks(part(card("Weekly Add"), ".psl-season-meter"), [["height", "0.5rem"]], PHONE_VIEWPORT)).toEqual([]);
    expect(phoneText("Your standing")).toBe("1stof 21-0record5points");
    expect(wrongLooks(card("Your standing"), [["min-height", "0"]], PHONE_VIEWPORT)).toEqual([]);
    expect(phoneText("Your season cards")).toBe("My season pool My season decks");
    const links = part(card("Your season cards"), ".psl-season-card-links");
    expect(
      wrongLooks(links, [["grid-template-columns", "repeat(2, minmax(0, 1fr))"], ["gap", "0.5rem"]], PHONE_VIEWPORT)
    ).toEqual([]);
    expect(wrongLooks(links.firstElementChild, [["justify-content", "center"]], PHONE_VIEWPORT)).toEqual([]);
    // The labels and counts stay for screen readers.
    expect(within(card("Your standing")).getByRole("heading", { name: "Your standing" })).toBeTruthy();
    expect(within(card("Your season cards")).getByRole("button", { name: "My season pool 3 cards" })).toBeTruthy();
  });

  it("draws the players table flush in its panel, with the mockup's head, toggle, rows and marks (18 to 25, 45)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const players = await screen.findByRole("region", { name: "Players" });
    expect(wrongLooks(players, [["padding", "0"], ["gap", "0"]])).toEqual([]);
    const toggle = within(players).getByRole("group", { name: "Players view" });
    expect(wrongLooks(toggle, [["background", "var(--field-bg)"], ["border", "1px solid var(--border-color)"]])).toEqual([]);
    expect(
      wrongLooks(within(toggle).getByRole("button", { name: "Standings" }), [
        ["background", "var(--psl-chip-done-bg)"],
        ["color", "var(--accent-gold-hover)"]
      ])
    ).toEqual([]);
    expect(wrongLooks(within(players).getByText("As of week 1"), [["font-size", "0.8125rem"]])).toEqual([]);

    const table = within(players).getByRole("table", { name: "Current standings" });
    expect(wrongLooks(table, [["border", "0"], [["background", "background-color"], "transparent"]])).toEqual([]);
    const [head, leader, second] = within(table).getAllByRole("row");
    // Bulma's own left for the names.
    for (const [index, align] of ["center", null, "right", "right", "right", "right"].entries()) {
      const aligned: Look[] = align ? [["text-align", align]] : [];
      expect(
        wrongLooks(head.children[index], [
          ...aligned,
          ["font-size", "0.78125rem"],
          ["font-weight", "600"],
          ["color", "var(--psl-text-muted)"],
          ["padding", "0.5625rem 0.75rem"],
          ["border-width", "0 0 1px"],
          ["border-color", "var(--border-color)"]
        ]),
        head.children[index].textContent ?? ""
      ).toEqual([]);
      // The last row keeps its line, over the foot.
      expect(
        wrongLooks(second.children[index], [
          ...aligned,
          ["height", "2.875rem"],
          ["padding", "0 0.75rem"],
          ["border-color", "var(--psl-row-line)"],
          ["border-bottom-width", "1px"]
        ]),
        second.children[index].textContent ?? ""
      ).toEqual([]);
    }
    const [rank, player, , , points, powerRanking] = leader.children;
    expect(wrongLooks(rank, [["font-weight", "600"], ["color", "var(--accent-gold-hover)"]])).toEqual([]);
    expect(wrongLooks(points, [["font-weight", "700"], ["color", "var(--accent-gold-hover)"]])).toEqual([]);
    expect(powerRanking.textContent).toBe("–");
    const picture = within(player as HTMLElement).getByRole("img", { name: "Planeswalker profile picture" });
    expect(wrongLooks(picture, [["width", "24px"], ["height", "24px"]])).toEqual([]);
    const mark = part(leader, ".psl-season-leader");
    expect(wrongLooks(mark, [["font-size", "0.8125rem"], ["font-weight", "inherit"], ["color", "var(--accent-gold-hover)"]])).toEqual([]);
    // The crown alone, its word kept for screen readers (D-233); a phone shows no pictures (45).
    expect(within(mark).getByText("Leader").className).toBe("is-sr-only");
    expect(mark.textContent).toBe("♛ Leader");
    expect(wrongLooks(picture, [["display", "none"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(rank, [["background", "var(--psl-row-own-bg)"], ["box-shadow", "inset 3px 0 0 var(--psl-gold)"]])).toEqual([]);
    expect(wrongLooks(part(leader, ".psl-season-you"), [["font-size", "0.6875rem"]])).toEqual([]);
    const name = within(second).getByRole("button", { name: "View Member's card pool" });
    expect(
      wrongLooks(name, [
        ["text-decoration-color", "color-mix(in srgb, var(--psl-gold) 45%, transparent)"],
        [["min-block-size", "min-height"], "1.5rem"]
      ])
    ).toEqual([]);
    expect(darkTheme()).toContain("--psl-row-line: color-mix(in srgb, var(--accent-gold) 8%, transparent);");
    expect(darkTheme()).toContain("--psl-row-own-bg: color-mix(in srgb, var(--accent-gold) 9%, transparent);");
    const foot = part(players, ".psl-season-panel-foot");
    expect(foot.textContent).toBe("Click a player's name to see their card pool.");
    expect(wrongLooks(foot, [["padding", "0.625rem 0.875rem"], ["font-size", "0.78125rem"]])).toEqual([]);
  });

  it("gives the card pools the same table, with each player's picture and a plain-weight name (33 to 35, 46)", async () => {
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const players = await showCardPools();
    const table = within(players).getByRole("table", { name: "Pool rarity breakdown" });
    const [head, own, member] = within(table).getAllByRole("row");
    expect(wrongLooks(head.children[2], [["text-align", "right"], ["color", "var(--psl-text-muted)"]])).toEqual([]);
    const cell = within(member).getByRole("rowheader");
    expect(within(cell).getByRole("img", { name: "Member profile picture" })).toBeTruthy();
    expect(
      wrongLooks(cell, [
        ["font-weight", "400"],
        ["height", "2.875rem"],
        ["padding", "0 0.75rem"],
        ["border-color", "var(--psl-row-line)"]
      ])
    ).toEqual([]);
    // The first row has no leader mark here, as in the mockup.
    expect(within(own).queryByText("Leader")).toBeNull();
    expect(wrongLooks(own.firstElementChild, [["box-shadow", "inset 3px 0 0 var(--psl-gold)"]])).toEqual([]);
    const meter = part(member, ".psl-season-meter");
    expect(
      wrongLooks(meter, [["width", "46px"], ["height", "5px"], ["border-radius", "3px"], ["margin-right", "0.5rem"]])
    ).toEqual([]);
    // Phones: plain names, the packs at the right, and no meters.
    const name = within(cell).getByRole("button", { name: "View Member's card pool" });
    expect(wrongLooks(name, [["text-decoration-line", "none"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(meter, [["display", "none"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(meter.parentElement, [["text-align", "right"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(head.children[1], [["text-align", "right"]], PHONE_VIEWPORT)).toEqual([]);
  });

  it("draws the week's matches as the mockup's compact rows (26 to 32, 47 to 49)", async () => {
    seasonPageFetch({ schedule: everyMatchState() });

    renderAt("/seasons/season-1");

    const matches = await screen.findByRole("region", { name: "Week 1 matches" });
    const own = within(matches).getByRole("article", { name: "Match 1: Planeswalker vs Member" });
    expect(
      wrongLooks(own, [
        ["grid-template-columns", "2.375rem minmax(0, 1fr) auto"],
        ["padding", "0.625rem 0.875rem"],
        ["gap", "0.75rem"],
        ["border-bottom", "1px solid var(--psl-row-line)"],
        ["background", "var(--psl-row-own-bg)"]
      ])
    ).toEqual([]);
    expect(
      wrongLooks(part(own, ".psl-season-seat"), [
        ["width", "2.125rem"],
        ["height", "2.125rem"],
        [["border-color", "border"], "var(--psl-gold)"],
        ["font-size", "0.59375rem"],
        ["font-weight", "700"],
        ["letter-spacing", "0.04em"],
        ["color", "var(--accent-gold-hover)"]
      ])
    ).toEqual([]);
    const tableSeat = part(within(matches).getByRole("article", { name: "Match 2: Draft Fan vs Member" }), ".psl-season-seat");
    expect(
      wrongLooks(tableSeat, [
        ["border", "1px solid var(--border-color-strong)"],
        ["font-size", "0.6875rem"],
        ["font-weight", undefined],
        ["letter-spacing", undefined],
        ["color", "var(--psl-text-muted)"]
      ])
    ).toEqual([]);
    expect(
      wrongLooks(tableSeat.querySelector("b"), [
        ["font-size", "0.875rem"],
        ["font-weight", "700"],
        ["color", "var(--psl-text-strong)"]
      ])
    ).toEqual([]);

    const line = part(own, ".psl-season-match-line");
    expect(shown(line)).toEqual(["#1PlaneswalkerYou1-0vs#2Member0-1", "PlaneswalkerYou1-0vsMember0-1"]);
    expect(wrongLooks(line, [["font-size", "0.875rem"], ["gap", "0.25rem 0.5rem"]])).toEqual([]);
    expect(
      wrongLooks(within(own).getByRole("img", { name: "Member profile picture" }), [["width", "24px"], ["height", "24px"]])
    ).toEqual([]);
    expect(
      wrongLooks(within(own).getByText("#2"), [
        ["font-size", "0.71875rem"],
        ["color", "var(--psl-text-muted)"],
        ["margin-right", "-4px"]
      ])
    ).toEqual([]);
    for (const text of ["0-1", "vs"]) {
      expect(
        wrongLooks(within(own).getByText(text), [
          ["font-size", "var(--psl-label-size)"],
          ["font-weight", "inherit"],
          ["letter-spacing", undefined],
          ["color", "var(--psl-text-muted)"]
        ]),
        text
      ).toEqual([]);
    }
    const time = within(own).getByText("Sun, Jun 7 · 4:00 PM EDT");
    expect(wrongLooks(time, [["font-size", "0.78125rem"], ["color", "var(--psl-text-muted)"]])).toEqual([]);
    expect(wrongLooks(part(own, ".psl-season-match-result"), [["gap", "0.375rem"], ["align-items", "flex-end"]])).toEqual([]);
    expect(wrongLooks(part(own, ".psl-card-go-link"), [["font-size", "0.8125rem"]])).toEqual([]);

    // On a phone the two players stack, the week's dates leave the head (49) and the bye is one line (48).
    expect(wrongLooks(own, [["grid-template-columns", "2.125rem minmax(0, 1fr)"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(line, [["flex-direction", "column"]], PHONE_VIEWPORT)).toEqual([]);
    const opponent = within(own).getByText("vs").parentElement as HTMLElement;
    expect(opponent.className).toBe("psl-season-match-opponent");
    expect(within(opponent).getByRole("button", { name: "View Member's card pool" })).toBeTruthy();
    expect(shown(part(matches, ".psl-season-panel-note"))).toEqual(["Jun 6 – Jun 12 · 2 of 7 played", "2 of 7 played"]);
    const bye = within(matches).getByRole("article", { name: "Bye: Draft Fan" });
    expect(shown(part(bye, ".psl-season-match-players"))).toEqual([
      "Draft Fan0-0has a byeNo opponent seated",
      "Draft Fanhas a bye"
    ]);
    expect(wrongLooks(part(bye, ".psl-season-match-line"), [["flex-direction", "row"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(part(bye, ".psl-season-match-player .psl-season-player-name"), [["color", "var(--psl-text-strong)"]])).toEqual([]);
  });

  it("shows every match state's chip, its Match details rule, and an empty seat as the mockup does", async () => {
    seasonPageFetch({ schedule: everyMatchState() });

    renderAt("/seasons/season-1");

    const matches = await screen.findByRole("region", { name: "Week 1 matches" });
    const chips = within(matches)
      .getAllByRole("article")
      .map((row) => {
        const chip = part(row, ".psl-season-status");
        return [chip.textContent, chip.className, within(row).queryByRole("link") !== null];
      });
    expect(chips).toEqual([
      ["Not played", "psl-season-status is-muted", true],
      ["Member won 2-1", "psl-season-status is-done", true],
      ["Awaiting confirmation", "psl-season-status is-wait", false],
      ["Dispute", "psl-season-status is-bad", false],
      ["Forfeit", "psl-season-status is-done", true],
      ["Cancelled", "psl-season-status is-muted", true],
      ["TBD", "psl-season-status is-muted", false],
      ["Bye", "psl-season-status is-muted", false]
    ]);
    expect(
      wrongLooks(within(matches).getByText("Dispute"), [
        ["background", "var(--psl-chip-red-bg)"],
        ["border-color", "var(--danger-border)"],
        ["color", "var(--psl-error-text)"]
      ])
    ).toEqual([]);
    const open = within(matches).getByRole("article", { name: "Match 7: Draft Fan vs TBD" });
    expect(shownText(part(open, ".psl-season-match-opponent"), DESKTOP_VIEWPORT)).toBe("vs?TBD · Awaiting seat");
    expect(within(open).queryByRole("img", { name: "TBD profile picture" })).toBeNull();
    const seat = within(open).getByText("?");
    expect(seat.getAttribute("aria-hidden")).toBe("true");
    expect(
      wrongLooks(seat, [["width", "24px"], ["background", "var(--surface-overlay)"], ["color", "var(--psl-text-muted)"]])
    ).toEqual([]);
    expect(wrongLooks(within(open).getByText("TBD · Awaiting seat"), [["color", "var(--psl-text-muted)"]])).toEqual([]);
    expect(within(open).getByText("Time TBD")).toBeTruthy();
  });

  it("keeps a phone's panels compact: no date beside Players, and one line under the table (44)", async () => {
    onPhone();
    seasonPageFetch();

    renderAt("/seasons/season-1");

    const players = await screen.findByRole("region", { name: "Players" });
    expect(shownText(part(players, ".psl-season-panel-head"), PHONE_VIEWPORT)).toBe("PlayersStandingsCard pools");
    expect(within(players).getByText("As of week 1")).toBeTruthy();
    expect(wrongLooks(part(players, ".psl-season-toggle"), [["margin-left", "auto"]], PHONE_VIEWPORT)).toEqual([]);
    const foot = part(players, ".psl-season-panel-foot");
    expect(foot.textContent).toBe("Swipe the table for more columns");
    expect(wrongLooks(foot, [["padding", "0.5rem 0.875rem"], ["font-size", "0.75rem"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(part(players, ".psl-season-table"), [["min-width", "520px"]], PHONE_VIEWPORT)).toEqual([]);
    expect(wrongLooks(document.querySelector(".psl-season-page"), [["gap", "0.75rem"]], PHONE_VIEWPORT)).toEqual([]);
  });

  it("shows an upcoming season's start without a near year, its facts three by three and its draft weeks as rows (50 to 53)", async () => {
    const { season } = upcomingSeasonEnvelope() as { season: Record<string, unknown> };
    const draft = withWeekOneBye(draftScheduleEnvelope()) as {
      schedule: Record<string, unknown> & { matches: Array<Record<string, unknown>>; rounds: Array<Record<string, unknown>> };
    };
    const [round] = draft.schedule.rounds;
    const [match] = draft.schedule.matches;
    const fetchMock = seasonPageFetch({
      schedule: {
        schedule: {
          ...draft.schedule,
          rounds: [round, { ...round, id: "round-2", label: "Round 2", round_number: 2 }],
          matches: [...draft.schedule.matches, { ...match, id: "match-2", round_label: "Round 2", round_number: 2 }]
        }
      },
      season: { season: { ...season, active_participant_count: 8, participant_limit: 9, season_start_date: "2027-01-31" } }
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1");

    const band = await screen.findByRole("region", { name: "Friday Sealed" });
    expect(within(band).getByText("Starts Sun, Jan 31 · Accepted 8 of 9")).toBeTruthy();

    const info = screen.getByRole("region", { name: "Upcoming season information" });
    expect(
      [...info.querySelectorAll(".psl-season-info-item")].map((item) => [...item.children].map((value) => value.textContent))
    ).toEqual([
      ["Selected set", "Foundations (FDN)"],
      ["Additional set", "Draft Favorites"],
      ["Regular season", "Jan 31 – Aug 29"],
      ["Playoff window", "Sep 5 – Sep 12"],
      ["Week start", "Saturday"],
      ["Participants", "8 of 9"],
      ["Playoffs", "All players · play-in 8 vs 9"],
      ["Deck minimum", "40 cards"],
      ["Max copies", "No maximum"],
      ["Initial packs", "6"],
      ["Season packs", "12"],
      ["Additional season packs", "4"]
    ]);
    const grid = part(info, ".psl-season-info-grid");
    expect(
      wrongLooks(grid, [
        ["grid-template-columns", "repeat(3, minmax(0, 1fr))"],
        ["gap", "0.625rem"],
        ["padding", "0.75rem 1rem 1rem"]
      ])
    ).toEqual([]);
    expect(
      wrongLooks(grid.firstElementChild, [["padding", "0.5rem 0.625rem"], ["background", "transparent"], ["font-size", "0.8125rem"]])
    ).toEqual([]);
    expect(
      wrongLooks(part(grid, "dt"), [["font-size", "0.71875rem"], ["letter-spacing", "0"], ["text-transform", "none"]])
    ).toEqual([]);
    expect(wrongLooks(part(grid, "dd"), [["font-weight", "400"]])).toEqual([]);

    const schedule = screen.getByRole("region", { name: "Draft schedule" });
    const rows = () => within(schedule).getAllByRole("article");
    const pageText = () => part(schedule, ".psl-season-panel-head").textContent;
    expect(within(schedule).queryByRole("table")).toBeNull();
    expect(pageText()).toBe("Draft scheduleWeek 1 of 2");
    expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual(["Match 1: Planeswalker vs Member", "Bye: Draft Fan"]);
    expect(rows().map((row) => part(row, ".psl-season-match-players").textContent)).toEqual([
      "PlaneswalkervsMember",
      "Draft Fanhas a bye"
    ]);
    expect(rows().map((row) => part(row, '.psl-season-seat [aria-hidden="true"]').textContent)).toEqual(["W1", "W1"]);
    expect(within(rows()[0]).getByText("Week 1")).toBeTruthy();
    for (const name of ["Previous week", "Next week"]) {
      const step = within(schedule).getByRole("button", { name });
      expect(
        wrongLooks(step, [
          ["width", "var(--control-size)"],
          [["min-block-size", "min-height"], "1.875rem"],
          [["height", "block-size"], "auto"]
        ]),
        name
      ).toEqual([]);
    }
    expect((within(schedule).getByRole("button", { name: "Previous week" }) as HTMLButtonElement).disabled).toBe(true);

    // Another player's name opens their card pool, as on an active season's page; the viewer's own is plain text.
    expect(within(schedule).queryByRole("button", { name: "View Planeswalker's card pool" })).toBeNull();
    const pageAnswer = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation(async (input: RequestInfo | URL) =>
      String(input).includes("/card-pools/user-2") ? jsonResponse(cardPoolEnvelope("user-2", "Member")) : pageAnswer(input)
    );
    await user.click(within(schedule).getByRole("button", { name: "View Member's card pool" }));
    const pool = await screen.findByRole("dialog", { name: "Member's card pool" });
    await user.click(within(pool).getByRole("button", { name: "Close" }));

    await user.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(pageText()).toBe("Draft scheduleWeek 2 of 2");
    expect(rows().map((row) => row.getAttribute("aria-label"))).toEqual(["Match 1: Planeswalker vs Member"]);
    expect((within(schedule).getByRole("button", { name: "Next week" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("draws the playoffs as the mockup's bracket of named rounds, with a normal Open playoff page button (54)", async () => {
    const [row] = (standingsEnvelope() as { standings: Array<Record<string, unknown>> }).standings;
    seasonPageFetch({
      bracket: playInBracketEnvelope(),
      season: seasonWith({ lifecycle_phase: "playoffs" }),
      standings: {
        standings: ["user-a", "user-b", "user-1", "user-c", "user-d", "user-e", "user-2"].map((id, index) => ({
          ...row,
          rank: index + 1,
          member: { id, username: id, display_name: id === "user-1" ? "Planeswalker" : id }
        }))
      }
    });

    renderAt("/seasons/season-1");

    const playoffs = await screen.findByRole("region", { name: "Playoffs" });
    expect(within(playoffs).getByRole("link", { name: "Open playoff page" }).className).toBe("button psl-season-panel-action");
    expect(screen.getByText("Playoffs · Quarterfinals")).toBeTruthy();
    const players = (match: Element) => [...match.children].map((slot) => shownText(slot, DESKTOP_VIEWPORT)).join(" | ");
    const rounds = [...playoffs.querySelectorAll<HTMLElement>(".psl-season-bracket-round")].map((round) => [
      within(round).getByRole("heading", { level: 3 }).textContent,
      ...[...round.querySelectorAll(".psl-season-bracket-match")].map(players)
    ]);
    // The placement matches are on the playoff page.
    expect(rounds).toEqual([
      ["Play-in", "#6 user-e | #7 user-2"],
      ["Quarterfinals", "#3 Planeswalker | #7 user-2", "#4 user-c | #5 user-d"],
      ["Semifinals", "#1 user-a | TBD", "#2 user-b | TBD"],
      ["Final", "TBD | TBD"]
    ]);
    const winner = part(playoffs, ".psl-season-bracket-match > .is-winner");
    expect(winner.textContent).toBe("#7 user-2 won");
    expect(wrongLooks(winner, [["font-weight", "700"], ["color", "var(--accent-gold-hover)"]])).toEqual([]);
    // Each match with both players still opens its page.
    expect(
      within(playoffs).getByRole("link", { name: "Open playoff match Planeswalker vs user-2" }).getAttribute("href")
    ).toBe("/seasons/season-1/matches/match-2");
    expect(within(playoffs).queryByRole("link", { name: "Open playoff match user-a vs TBD" })).toBeNull();
    // The link's name stands in for its text, so it says who won too.
    expect(within(playoffs).getByRole("link", { name: "Open playoff match user-e vs user-2, user-2 won" })).toBeTruthy();
    expect(
      wrongLooks(part(playoffs, ".psl-season-bracket"), [["gap", "0.75rem"], ["padding", "0.75rem 1rem 1rem"], ["overflow-x", "auto"]])
    ).toEqual([]);
    expect(headingProblems()).toEqual([]);
  });

  it("tints the catch-up strip red under the band, with today's words (55)", async () => {
    seasonPageFetch({ season: seasonWith({ in_catch_up: true }) });

    renderAt("/seasons/season-1");

    const banner = await screen.findByText(/^This season is in catch-up\. Enter past weeks,/);
    expect(
      wrongLooks(banner, [
        ["background", "var(--psl-banner-red-bg)"],
        ["border", "1px solid var(--danger-border)"],
        ["border-radius", "10px"],
        ["padding", "0.625rem 0.875rem"],
        ["font-size", "0.84375rem"],
        ["color", "var(--psl-text-strong)"]
      ])
    ).toEqual([]);
  });

  it.each([
    ["the final's score", matchResultEnvelope("confirmed", [], "match-5"), "Won the final 2-1 · 1-0 in the regular season"],
    ["only the record when the final has no score", { locked_reason: null, result: null }, "1-0 in the regular season"]
  ])("gives the champion %s beside their record (56)", async (_name, result, text) => {
    const fetchMock = seasonPageFetch({
      bracket: playoffBracketEnvelope("finalized"),
      result,
      season: seasonWith({ lifecycle_phase: "archive_ready", status: "completed" })
    });

    renderAt("/seasons/season-1");

    const champion = await screen.findByRole("region", { name: "Champion" });
    await waitFor(() => {
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toContain("/api/v1/seasons/season-1/matches/match-5/result");
    });
    const line = await within(champion).findByText(text);
    expect(wrongLooks(line, [["font-size", "0.8125rem"]])).toEqual([]);
    expect(
      wrongLooks(within(champion).getByText("Planeswalker"), [["font-size", "1.125rem"], ["font-weight", "700"]])
    ).toEqual([]);
    expect(
      wrongLooks(champion, [
        ["padding", "0.875rem 1rem"],
        ["gap", "0.875rem"],
        ["border-radius", "12px"],
        ["background", "linear-gradient(135deg, var(--psl-gold-soft), transparent 70%), var(--psl-panel-bg)"]
      ])
    ).toEqual([]);
    expect(
      wrongLooks(within(champion).getByRole("img", { name: "Planeswalker profile picture" }), [["width", "38px"], ["height", "38px"]])
    ).toEqual([]);
  });

  it("puts the champion's games first when they won the final from the second seat (56)", async () => {
    const { playoff_bracket: bracket } = playoffBracketEnvelope("finalized") as {
      playoff_bracket: { matches: Array<Record<string, unknown>> };
    };
    const { result } = matchResultEnvelope("confirmed", [], "match-5") as { result: Record<string, unknown> };
    seasonPageFetch({
      bracket: {
        playoff_bracket: {
          ...bracket,
          matches: bracket.matches.map((match) =>
            match.match_id === "match-5" ? { ...match, player_one_user_id: "user-2", player_two_user_id: "user-1" } : match
          )
        }
      },
      result: { result: { ...result, player_one_game_wins: 1, player_two_game_wins: 2 } },
      season: seasonWith({ lifecycle_phase: "archive_ready", status: "completed" })
    });

    renderAt("/seasons/season-1");

    const champion = await screen.findByRole("region", { name: "Champion" });
    expect(await within(champion).findByText("Won the final 2-1 · 1-0 in the regular season")).toBeTruthy();
  });

  it("names the champion and their record when the final's result can't be read (56)", async () => {
    const fetchMock = seasonPageFetch({
      bracket: playoffBracketEnvelope("finalized"),
      season: seasonWith({ lifecycle_phase: "archive_ready", status: "completed" })
    });
    const pageAnswer = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    const refused = vi.fn(() => jsonResponse({ error: { code: "internal_error", message: "Broken." } }, { status: 500 }));
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).endsWith("/matches/match-5/result") ? Promise.resolve(refused()) : pageAnswer(input)
    );

    renderAt("/seasons/season-1");

    await waitFor(() => expect(refused).toHaveBeenCalled());
    // Let the refusal reach the page before reading it.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const champion = screen.getByRole("region", { name: "Champion" });
    expect(part(champion, ".psl-season-champion-record").textContent).toBe("1-0 in the regular season");
    expect(within(champion).getByText("Planeswalker")).toBeTruthy();
    expect(screen.queryByText("Broken.")).toBeNull();
  });

  it("holds the band's and the panels' space while the season loads (57)", async () => {
    // Made before the page asks, so answering can't come too early for the request.
    let answerSeason: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answerSeason = resolve;
    });
    const fetchMock = seasonPageFetch();
    const pageAnswer = fetchMock.getMockImplementation() as (input: RequestInfo | URL) => Promise<Response>;
    fetchMock.mockImplementation((input: RequestInfo | URL) =>
      String(input).endsWith("/seasons/season-1")
        ? answered.then(() => jsonResponse(seasonEnvelope("member", "active")))
        : pageAnswer(input)
    );

    renderAt("/seasons/season-1");

    const loading = await screen.findByText("Loading the season…");
    const status = loading.closest('[role="status"]') as HTMLElement;
    expect(loading.className).toBe("is-sr-only");
    expect(status.querySelectorAll(".psl-season-band")).toHaveLength(1);
    expect(status.querySelectorAll(".psl-season-panel")).toHaveLength(2);
    expect(status.querySelectorAll(".psl-skeleton").length).toBeGreaterThan(3);
    // Nothing to read or reach but the one line.
    expect(status.textContent).toBe("Loading the season…");
    expect(screen.queryByRole("region", { name: "Players" })).toBeNull();

    await act(async () => {
      answerSeason();
    });

    expect(await screen.findByRole("region", { name: "Players" })).toBeTruthy();
    expect(screen.queryByText("Loading the season…")).toBeNull();
  });

  it("writes an empty week's and an unpublished bracket's words in the mockup's centered serif line", async () => {
    seasonPageFetch({ season: seasonWith({ lifecycle_phase: "playoffs" }), schedule: { schedule: { ...(twoWeekScheduleEnvelope() as { schedule: object }).schedule, matches: [] } } });

    renderAt("/seasons/season-1");

    await screen.findByRole("region", { name: "Playoffs" });
    for (const text of ["No published playoff bracket yet.", "No matches are scheduled for this week."]) {
      expect(
        wrongLooks(screen.getByText(text), [
          ["font-family", "var(--psl-font-body)"],
          ["font-size", "0.96875rem"],
          ["padding", "0.875rem"],
          ["text-align", "center"],
          ["color", "var(--psl-text-muted)"]
        ]),
        text
      ).toEqual([]);
    }
  });
});

describe("match page redesign (#733)", () => {
  // The match page's requests, answered by path: Planeswalker's own Week 1 match against Member, agreed for
  // Sun, Jun 7 at 4:00 PM EDT, with no result yet (#740), unless a test says otherwise. onRequest answers first.
  interface MatchPageAnswers {
    agreedAt?: string | null;
    bracket?: unknown;
    decks?: unknown;
    onRequest?: (method: string, path: string, body: Record<string, unknown> | null) => Response | undefined;
    result?: unknown;
    role?: "commissioner" | "member" | null;
    roles?: string[];
    schedule?: unknown;
  }

  function answerMatchPage(answers: MatchPageAnswers = {}) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/v1", "");
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
      const answer = answers.onRequest?.(method, path, body);
      if (answer) {
        return answer;
      }
      if (path === "/auth/me") {
        // A commissioner's account holds the Commissioner role's matches.write (#902).
        const keys = answers.role === "commissioner" ? ["matches.write"] : [];
        return verifiedUserResponse(answers.roles ?? ["user"], null, keys);
      }
      if (path === "/seasons/season-1") {
        return jsonResponse(seasonEnvelope(answers.role === undefined ? "member" : answers.role, "scheduled"));
      }
      if (path.startsWith("/seasons/season-1/schedule?")) {
        return jsonResponse(
          answers.schedule ??
            buildScheduleEnvelope(
              "published",
              "Planeswalker",
              "Member",
              answers.agreedAt === undefined ? "2026-06-07T20:00:00Z" : answers.agreedAt
            )
        );
      }
      if (path === "/seasons/season-1/standings") {
        return jsonResponse(standingsEnvelope());
      }
      if (path.endsWith("/result") && method === "GET") {
        return jsonResponse(answers.result ?? { result: null, locked_reason: null });
      }
      if (path.startsWith("/seasons/season-1/decks/")) {
        return jsonResponse(answers.decks ?? seasonDecksEnvelope());
      }
      if (path === "/seasons/season-1/playoffs") {
        return answers.bracket
          ? jsonResponse(answers.bracket)
          : jsonResponse({ error: { code: "playoff_not_found", message: "Playoffs not found." } }, { status: 404 });
      }
      if (path.startsWith("/seasons/season-1/participants")) {
        return jsonResponse(participantsResponse(false));
      }
      return jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function sentRequests(fetchMock: ReturnType<typeof answerMatchPage>, method: string): Array<[string, unknown]> {
    return fetchMock.mock.calls
      .filter(([, init]) => ((init as RequestInit | undefined)?.method ?? "GET") === method)
      .map(([url, init]) => [String(url), JSON.parse(String((init as RequestInit | undefined)?.body ?? "null"))]);
  }

  function withResult(envelope: unknown, fields: Record<string, unknown> = {}, lockedReason: string | null = null) {
    const { result } = envelope as { result: Record<string, unknown> };
    return { result: { ...result, ...fields }, locked_reason: lockedReason };
  }

  async function findBand(name = "Planeswalker vs Member"): Promise<HTMLElement> {
    return screen.findByRole("region", { name });
  }

  it("shows both players, the week, the agreed time and the steps in one band, and asks for a time first (#733, #734)", async () => {
    const fetchMock = answerMatchPage({ agreedAt: null });

    renderAt("/seasons/season-1/matches/match-1");

    const band = await findBand();
    // Records with an en dash, as the Match mockup draws them (#790).
    expect(await within(band).findByText("You · 1st · 1–0")).toBeTruthy();
    expect(within(band).getByText("2nd · 0–1")).toBeTruthy();
    expect(within(band).getByText("VS")).toBeTruthy();
    expect(await within(band).findByText("Time not set")).toBeTruthy();
    expect(within(band).getByText("Week 1").parentElement?.textContent).toBe("Week 1 · Sat, Jun 6 – Fri, Jun 12");
    expect(within(band).getByText("not set").parentElement?.textContent).toBe("Agreed time: not set");
    expect(within(band).getByText("Main table")).toBeTruthy();
    expect(within(band).getByText("Friday Sealed")).toBeTruthy();
    expect(within(band).getByRole("link", { name: "Back to season" }).getAttribute("href")).toBe("/seasons/season-1");

    const steps = screen.getByRole("list", { name: "Steps" });
    expect(within(steps).getAllByRole("listitem").map((step) => step.textContent)).toEqual([
      "1Agree a timeTimeNot set yet",
      "2PlayPlayAny day in Week 1",
      "3Enter the resultResultOpens at the match time",
      "4Member confirmsConfirmOr disputes it"
    ]);
    expect(within(steps).getByText("Agree a time").closest("li")?.getAttribute("aria-current")).toBe("step");

    expect(screen.getByRole("heading", { level: 2, name: "Agree a time with Member" })).toBeTruthy();
    const days = within(screen.getByRole("radiogroup", { name: "Day" })).getAllByRole("radio");
    expect(days).toHaveLength(7);
    expect([days[0], days[6]].map((day) => day.getAttribute("aria-label"))).toEqual(["Saturday, June 6", "Friday, June 12"]);
    expect(screen.getByText("your time, EDT")).toBeTruthy();
    expect(
      screen.getByText(
        "Only you and Member can set it. Either of you can change or clear it until a result is entered; Member gets a notification."
      )
    ).toBeTruthy();

    // One lock box asks for a time first; the old texts are gone (#734).
    const result = screen.getByRole("region", { name: "Result" });
    expect(within(result).getByText("Result entry opens at the match time")).toBeTruthy();
    expect(within(result).getByText(/^Set a match time above first\./)).toBeTruthy();
    expect(within(result).getByText("Not entered")).toBeTruthy();
    expect(screen.queryByText("Results unlock after the scheduled match time.")).toBeNull();
    expect(screen.queryByText(/Deck used unlocks/)).toBeNull();
    expect(screen.queryByText(/If you played a season deck/)).toBeNull();

    const matchTime = screen.getByRole("region", { name: "Match time" });
    expect(within(matchTime).getByText("Agreed time").nextElementSibling?.textContent).toBe("Not set");
    expect(within(matchTime).getByText("Week ends").nextElementSibling?.textContent).toBe("Fri, Jun 12, 11:59 PM EDT");
    const decks = screen.getByRole("region", { name: "Decks" });
    expect(within(decks).getByText("Planeswalker").nextElementSibling?.textContent).toBe(
      "You pick it when you enter the result"
    );
    expect(within(decks).getByText("Member").nextElementSibling?.textContent).toBe("Shown when the result is confirmed");
    expect(screen.getByRole("heading", { level: 2, name: "How results work" })).toBeTruthy();
    expect(headingProblems()).toEqual([]);
    // The result loads with no 404 (#740), and the decks wait for the match to start.
    expect(sentRequests(fetchMock, "GET").some(([url]) => url.includes("/decks/"))).toBe(false);
  });

  it("opens result entry with nothing picked, and Submit waits for a winner and a score (#738)", async () => {
    const fetchMock = answerMatchPage({
      onRequest: (method, path) =>
        method === "POST" && path.endsWith("/result")
          ? jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope(null)]), { status: 201 })
          : undefined
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("heading", { level: 2, name: "Enter the result" })).toBeTruthy();
    const winner = screen.getByRole("group", { name: "Winner" });
    const score = screen.getByRole("group", { name: /^Score/ });
    for (const radio of [...within(winner).getAllByRole("radio"), ...within(score).getAllByRole("radio")]) {
      expect((radio as HTMLInputElement).checked).toBe(false);
    }
    const submit = screen.getByRole("button", { name: "Submit result" }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.getByText("Pick a winner and a score.")).toBeTruthy();
    expect(
      screen.getByText(
        "Member and the commissioners see it now; everyone in the season once the result is confirmed or disputed. Up to 5,000 characters."
      )
    ).toBeTruthy();
    expect(screen.getByLabelText("Note (optional)")).toBeTruthy();
    expect(screen.getByLabelText("Deck played (optional)")).toBeTruthy();

    await user.click(within(winner).getByRole("radio", { name: "Member" }));
    expect(submit.disabled).toBe(true);
    await user.click(within(score).getByRole("radio", { name: "2–1" }));
    expect(submit.disabled).toBe(false);
    expect(screen.queryByText("Pick a winner and a score.")).toBeNull();
    await user.click(submit);
    expect(within(await findStepDialog("Submit result")).getByText("Submit this result: Member won 2–1?")).toBeTruthy();
    await confirmStep(user, "Submit result");

    expect(await screen.findByText("Result submitted.")).toBeTruthy();
    expect(sentRequests(fetchMock, "POST")).toEqual([
      [
        "/api/v1/seasons/season-1/matches/match-1/result",
        { note: null, player_one_game_wins: 1, player_two_game_wins: 2, season_deck_id: null, winner_user_id: "user-2" }
      ]
    ]);
    // One toast spot for the page (#738).
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("offers each deck by name, warns about a deck under the season's minimum, and still enters it (#756)", async () => {
    const decks = seasonDecksEnvelope() as { decks: Array<Record<string, unknown>> };
    const short = { ...decks.decks[0], id: "deck-2", name: "Borg Tempo", card_count: 0 };
    const fetchMock = answerMatchPage({
      decks: { decks: [...decks.decks, short] },
      onRequest: (method, path) =>
        method === "POST" && path.endsWith("/result")
          ? jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope(null)]), { status: 201 })
          : undefined
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const deck = (await screen.findByLabelText("Deck played (optional)")) as HTMLSelectElement;
    await waitFor(() => {
      expect([...deck.options].map((option) => option.textContent)).toEqual(["No deck", "Week One Tempo", "Borg Tempo"]);
    });
    await user.selectOptions(deck, "deck-1");
    expect(screen.queryByText(/Enter it anyway, or pick No deck\./)).toBeNull();
    await user.selectOptions(deck, "deck-2");
    expect(screen.getByText("Borg Tempo has 0 of 40 cards. Enter it anyway, or pick No deck.")).toBeTruthy();

    await user.click(screen.getByRole("radio", { name: /^Planeswalker/ }));
    await user.click(screen.getByRole("radio", { name: "2–0" }));
    await user.click(screen.getByRole("button", { name: "Submit result" }));
    await confirmStep(user, "Submit result");

    expect(await screen.findByText("Result submitted.")).toBeTruthy();
    expect(sentRequests(fetchMock, "POST")[0][1]).toMatchObject({ season_deck_id: "deck-2", winner_user_id: "user-1" });
  });

  it("shows the entry to its author with Edit result and a plain Withdraw, and asks before Cancel drops changes (#737, #738)", async () => {
    answerMatchPage({ result: withResult(matchResultEnvelope("pending", [resultSubmissionEnvelope("Close games.")])) });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const result = await screen.findByRole("region", { name: "Result" });
    expect(await within(result).findByText("Planeswalker won 2–0")).toBeTruthy();
    expect(within(result).getByText("You entered · Sun, Jun 7, 4:30 PM EDT")).toBeTruthy();
    expect(within(result).getByText("Close games.")).toBeTruthy();
    expect(
      paragraph(`Waiting for Member to confirm. It confirms on its own on ${ENTRY_DEADLINE_TEXT} unless Member disputes it.`)
    ).toBeTruthy();
    expect(within(await findBand()).getByText("Waiting for a result")).toBeTruthy();
    // The time is fixed once a result is entered (#737).
    expect(screen.queryByRole("button", { name: "Change time" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Match time" })).getByText("The time is fixed once a result is entered.")
    ).toBeTruthy();

    await user.click(within(result).getByRole("button", { name: "Withdraw" }));
    const withdraw = await findStepDialog("Withdraw result");
    expect(within(withdraw).getByRole("button", { name: "Withdraw result" }).className).not.toMatch(/is-danger/);
    await user.click(within(withdraw).getByRole("button", { name: "Keep it" }));

    await user.click(within(result).getByRole("button", { name: "Edit result" }));
    expect((screen.getByRole("radio", { name: /^Planeswalker/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: "2–0" }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole("radio", { name: "2–1" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    const leave = await findLeaveDialog();
    expect(within(leave).getByText("You have an unsaved result. Leave without saving?")).toBeTruthy();
    await user.click(within(leave).getByRole("button", { name: "Stay" }));
    expect((screen.getByRole("radio", { name: "2–1" }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByRole("button", { name: "Edit result" })).toBeTruthy();
  });

  it("lets the other player confirm with the deck they played, then moves focus to the Result heading (#738)", async () => {
    answerMatchPage({
      onRequest: (method, path) =>
        method === "POST" && path.endsWith("/result/confirm")
          ? jsonResponse(
              matchResultEnvelope("confirmed", [
                memberEntry(),
                resultSubmissionEnvelope(null, { id: "submission-3", kind: "confirm", submitted_at: "2026-06-08T13:00:00Z" })
              ])
            )
          : undefined,
      result: withResult(matchResultEnvelope("pending", [memberEntry()]))
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("heading", { level: 2, name: "Member entered the result" })).toBeTruthy();
    expect(within(await findBand()).getByText("Your answer")).toBeTruthy();
    expect(
      paragraph(
        `Is this right? Confirm it, or dispute it and a commissioner decides. If you do nothing it confirms on its own on ${ENTRY_DEADLINE_TEXT}.`
      )
    ).toBeTruthy();
    expect(screen.getByLabelText("Deck you played (optional)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dispute" }).className).toMatch(/is-danger/);

    await user.click(screen.getByRole("button", { name: "Dispute" }));
    expect(screen.getByLabelText("What happened? (optional)")).toBeTruthy();
    expect(screen.getByText("Everyone in the season can read it once you submit.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Submit dispute" }));
    const dispute = await findStepDialog("Submit dispute");
    expect(within(dispute).getByRole("button", { name: "Submit dispute" }).className).toMatch(/is-danger/);
    await user.click(within(dispute).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await user.click(screen.getByRole("button", { name: "Confirm result" }));
    await confirmStep(user, "Confirm result");

    expect(await screen.findByText("Result confirmed.")).toBeTruthy();
    const heading = await screen.findByRole("heading", { level: 2, name: "How it was decided" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("shows a final result winner first in the band, with the trail of who did what once (#733)", async () => {
    answerMatchPage({
      result: withResult(
        matchResultEnvelope("confirmed", [
          memberEntry({ winner_user_id: "user-2", player_one_game_wins: 1, player_two_game_wins: 2 }),
          resultSubmissionEnvelope(null, { id: "submission-3", kind: "confirm", submitted_at: "2026-06-08T13:00:00Z" })
        ]),
        { winner_user_id: "user-2", player_one_game_wins: 1, player_two_game_wins: 2, resolution_source: "player_confirm" }
      )
    });

    renderAt("/seasons/season-1/matches/match-1");

    const band = await findBand();
    // Scores read with an en dash, and the Final chip carries the mockups' check (#790).
    expect(await within(band).findByText("2–1")).toBeTruthy();
    expect(within(band).getByText("Final").querySelector("svg.lucide-circle-check")).toBeTruthy();
    expect(within(band).getByText("WINNER").closest(".psl-match-player")?.textContent).toContain("Member");
    expect(within(band).getByText("Sun, Jun 7, 4:00 PM EDT").parentElement?.textContent).toBe("Played Sun, Jun 7, 4:00 PM EDT");
    const trail = screen.getByRole("list", { name: "How it was decided" });
    expect(within(trail).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Member entered Member won 2–1Sun, Jun 7, 4:30 PM EDT",
      "GG.",
      "Planeswalker confirmed itMon, Jun 8, 9:00 AM EDT"
    ]);
    expect(screen.queryByRole("heading", { name: "How results work" })).toBeNull();
    expect(screen.queryByText("Confirmed")).toBeNull();
  });

  it.each([
    ["deadline_confirm", null, "Confirmed automatically: Member didn't answerTue, Jun 9, 6:15 PM"],
    ["submission_chosen", "user-9", "A commissioner settled it: Planeswalker won 2–0Tue, 6:15 PM"]
  ])("says how a %s result was decided (#733)", async (source, resolvedBy, line) => {
    answerMatchPage({
      result: withResult(matchResultEnvelope("confirmed", [resultSubmissionEnvelope(null)]), {
        player_two_game_wins: 0,
        resolution_source: source,
        resolved_at: "2026-06-09T22:15:00Z",
        resolved_by_user_id: resolvedBy
      })
    });

    renderAt("/seasons/season-1/matches/match-1");

    const trail = await screen.findByRole("list", { name: "How it was decided" });
    expect(within(trail).getAllByRole("listitem").at(-1)?.textContent).toBe(line);
  });

  it.each([
    ["forfeit", "Forfeit", "Planeswalker wins by forfeit", "Recorded as a 2–0 win. No decks for a forfeit."],
    ["cancelled", "Cancelled", "This match was cancelled with no points awarded.", null]
  ])("shows a %s result in the Result panel and the band chip (#733)", async (status, chip, text, note) => {
    answerMatchPage({ result: withResult(matchResultEnvelope(status as "forfeit")) });

    renderAt("/seasons/season-1/matches/match-1");

    const result = await screen.findByRole("region", { name: "Result" });
    expect(await within(result).findByText(text)).toBeTruthy();
    if (note) {
      expect(within(result).getByText(note)).toBeTruthy();
    }
    expect(within(await findBand()).getByText(chip)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
  });

  it.each([
    ["promises nothing about a regular match, which is settled silently", "match-1", false],
    ["still promises the notification for a playoff match", "match-5", true]
  ])("while the season catches up, a dispute %s", async (_name, matchId, promises) => {
    answerMatchPage({
      bracket: playoffBracketEnvelope(),
      onRequest: (_method, path) => {
        if (path !== "/seasons/season-1") {
          return undefined;
        }
        const { season } = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
        return jsonResponse({ season: { ...season, catch_up: true, in_catch_up: true } });
      },
      result: withResult(
        matchResultEnvelope("disputed", [resultSubmissionEnvelope("Close games."), memberEntry({ kind: "dispute" })], matchId)
      )
    });

    renderAt(`/seasons/season-1/matches/${matchId}`);

    const decides = (await screen.findByText("A commissioner will decide.")).parentElement;
    expect(decides?.textContent).toBe(
      `A commissioner will decide. ${promises ? "You'll get a notification when it's settled; nothing" : "Nothing"} to do for now.`
    );
  });

  it("says what happens next in a dispute (#734)", async () => {
    answerMatchPage({
      result: withResult(
        matchResultEnvelope("disputed", [
          resultSubmissionEnvelope("Close games."),
          memberEntry({
            kind: "dispute",
            note: "Game 3 never finished.",
            player_one_game_wins: null,
            player_two_game_wins: null,
            winner_user_id: null
          })
        ])
      )
    });

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByText("You'll get a notification when it's settled; nothing to do for now.", { exact: false })).toBeTruthy();
    expect(screen.getByText("A commissioner will decide.")).toBeTruthy();
    expect(screen.getByText("Member disputed · Sun, 4:30 PM")).toBeTruthy();
    expect(screen.getByText("No score")).toBeTruthy();
    expect(within(await findBand()).getByText("Disputed")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Commissioner" })).toBeNull();
  });

  it("shows no status tag while the result loads, and the error with Try again when it fails (#734)", async () => {
    let failResult: () => void = () => undefined;
    const resultHeld = new Promise<void>((resolve) => {
      failResult = resolve;
    });
    let attempts = 0;
    answerMatchPage();
    const pageFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/result")) {
        attempts += 1;
        if (attempts === 1) {
          await resultHeld;
          return jsonResponse({ error: { code: "server_error", message: "Boom" } }, { status: 500 });
        }
      }
      return pageFetch(input, init);
    }) as typeof fetch;
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const result = await screen.findByRole("region", { name: "Result" });
    expect(within(result).queryByText("Not entered")).toBeNull();
    expect(within(result).queryByText("Not submitted")).toBeNull();
    failResult();
    expect(await within(result).findByText("We couldn't load this match result.")).toBeTruthy();
    expect(within(result).queryByText("Not entered")).toBeNull();
    await user.click(within(result).getByRole("button", { name: "Try again" }));
    expect(await within(result).findByText("Not entered")).toBeTruthy();
  });

  it("shows a member who isn't playing that a result waits, with no deck hint and no deck request (#734)", async () => {
    const schedule = buildScheduleEnvelope("published", "Member", "Rival") as {
      schedule: { matches: Array<Record<string, unknown>> };
    };
    const [match] = schedule.schedule.matches;
    match.player_one = { id: "user-2", username: "member", display_name: "Member" };
    match.player_two = { id: "user-3", username: "rival", display_name: "Rival" };
    match.result_summary = {
      status: "entered",
      winner_user_id: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      display_text: "Result entered"
    };
    const fetchMock = answerMatchPage({ result: withResult(matchResultEnvelope("pending")), schedule });

    renderAt("/seasons/season-1/matches/match-1");

    const result = await screen.findByRole("region", { name: "Result" });
    expect(await within(result).findByText("Result entered")).toBeTruthy();
    expect(within(result).getByText("Waiting for the other player to confirm")).toBeTruthy();
    expect(within(result).getByText("The score shows once it's confirmed.")).toBeTruthy();
    // The tag says the same, from the schedule's public status, and nothing says who entered it or what (#780 R5).
    expect(within(result).getByText("Entered")).toBeTruthy();
    expect(matchChip()).toBe("Waiting for a result");
    expect(screen.queryByText("Not entered")).toBeNull();
    expect(screen.queryByText("Time not set")).toBeNull();
    expect(screen.queryByText(/won 2-|Member entered|Rival entered|on its own on/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(screen.queryByText(/season deck/)).toBeNull();
    expect(sentRequests(fetchMock, "GET").some(([url]) => url.includes("/decks/"))).toBe(false);
  });

  it("shows a member who isn't playing Not entered once a withdrawal or reset leaves the result empty (#780)", async () => {
    const schedule = buildScheduleEnvelope("published", "Member", "Rival") as {
      schedule: { matches: Array<Record<string, unknown>> };
    };
    const [match] = schedule.schedule.matches;
    match.player_one = { id: "user-2", username: "member", display_name: "Member" };
    match.player_two = { id: "user-3", username: "rival", display_name: "Rival" };
    answerMatchPage({ result: withResult(matchResultEnvelope("pending"), { attempt_number: 2 }), schedule });

    renderAt("/seasons/season-1/matches/match-1");

    const result = await screen.findByRole("region", { name: "Result" });
    expect(await within(result).findByText("Not entered")).toBeTruthy();
    expect(within(result).getByText("No result entered yet.")).toBeTruthy();
    expect(screen.queryByText("Result entered")).toBeNull();
    expect(screen.queryByText("Entered")).toBeNull();
  });

  it("shows the Commissioner panel to a commissioner from any link, with nothing picked, and not to a player (#736, #738)", async () => {
    const fetchMock = answerMatchPage({
      onRequest: (method, path) =>
        method === "POST" && path.endsWith("/result/resolve")
          ? jsonResponse(matchResultEnvelope("confirmed", [resultSubmissionEnvelope("Close games.")]))
          : undefined,
      result: withResult(
        matchResultEnvelope("disputed", [
          resultSubmissionEnvelope("Close games."),
          memberEntry({ kind: "dispute", player_one_game_wins: null, player_two_game_wins: null, winner_user_id: null })
        ])
      ),
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const panel = await screen.findByRole("region", { name: "Commissioner" });
    expect(within(await findBand()).getByRole("link", { name: "Back to season" })).toBeTruthy();
    expect(await within(panel).findByText("Planeswalker won 2–0")).toBeTruthy();
    for (const radio of within(panel).getAllByRole("radio")) {
      expect((radio as HTMLInputElement).checked).toBe(false);
    }
    expect((within(panel).getByRole("button", { name: "Save corrected result" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(panel).getByText("Pick a winner and a score first.")).toBeTruthy();
    expect((within(panel).getByRole("button", { name: "Record forfeit" }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(panel).getByText("Pick who wins the forfeit first.")).toBeTruthy();
    expect(within(panel).getByText("Clears both entries; Planeswalker and Member enter it again.")).toBeTruthy();

    await user.click(within(panel).getByRole("button", { name: "Cancel match" }));
    const cancelMatch = await findStepDialog("Cancel match");
    await user.click(within(cancelMatch).getByRole("button", { name: "Keep match" }));

    await user.click(within(panel).getByRole("button", { name: "Resolve with Planeswalker's entry" }));
    expect(
      within(await findStepDialog("Resolve result")).getByText(
        "Resolve this match with Planeswalker's entry: Planeswalker won 2–0?"
      )
    ).toBeTruthy();
    await confirmStep(user, "Resolve result");
    expect(await screen.findByText("Result resolved.")).toBeTruthy();
    expect(sentRequests(fetchMock, "POST")[0][1]).toEqual({ submission_id: "submission-1" });
  });

  it("asks before a correction replaces a final result, styled as risky (#738)", async () => {
    answerMatchPage({
      result: withResult(matchResultEnvelope("confirmed", [resultSubmissionEnvelope(null)])),
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const panel = await screen.findByRole("region", { name: "Commissioner" });
    await user.click(within(await within(panel).findByRole("group", { name: "Correction winner" })).getByRole("radio", { name: "Member" }));
    await user.click(within(within(panel).getByRole("group", { name: "Correction score" })).getByRole("radio", { name: "2–0" }));
    await user.click(within(panel).getByRole("button", { name: "Save corrected result" }));
    const dialog = await findStepDialog("Replace result");
    expect(within(dialog).getByText("Replace the final result (Planeswalker won 2–1) with Member won 2–0?")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Replace result" }).className).toMatch(/is-danger/);
  });

  it("keeps Back to Commissioner portal for a link from the portal (#736)", async () => {
    answerMatchPage({ role: "commissioner" });

    renderAt("/seasons/season-1/matches/match-1?from=commissioner");

    expect(
      within(await findBand()).getByRole("link", { name: "Back to Commissioner portal" }).getAttribute("href")
    ).toBe("/commissioner");
    expect(await screen.findByRole("region", { name: "Commissioner" })).toBeTruthy();
  });

  it("hides the result actions and the panel's controls on a locked result, and says why (#736)", async () => {
    const reason = "Regular-season results can't change once the playoff bracket is published.";
    answerMatchPage({
      result: withResult(matchResultEnvelope("pending", [memberEntry()]), {}, reason),
      role: "commissioner"
    });

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findAllByText(reason)).toHaveLength(2);
    expect(screen.getAllByText("This result can't change")).toHaveLength(2);
    for (const name of ["Confirm result", "Dispute", "Edit result", "Save corrected result", "Record forfeit", "Reset result", "Cancel match"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("shows an admin who isn't playing Set the time in the Match time panel (#737, #795)", async () => {
    const schedule = buildScheduleEnvelope("published", "Member", "Rival", null) as {
      schedule: { matches: Array<Record<string, unknown>> };
    };
    schedule.schedule.matches[0].player_one = { id: "user-2", username: "member", display_name: "Member" };
    schedule.schedule.matches[0].player_two = { id: "user-3", username: "rival", display_name: "Rival" };
    const fetchMock = answerMatchPage({
      onRequest: (method) => (method === "PUT" ? jsonResponse(matchEnvelope(null, "2026-06-10")) : undefined),
      role: null,
      roles: ["admin"],
      schedule
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Set the time" }));
    const panel = screen.getByRole("region", { name: "Match time" });
    expect(screen.queryByRole("heading", { name: /Agree a time/ })).toBeNull();
    await user.click(within(panel).getByRole("radio", { name: "Wednesday, June 10" }));
    await user.click(within(panel).getByRole("button", { name: "Save agreed time" }));
    expect((await findStepDialog("Save agreed time")).textContent).toContain(
      "Save the agreed day: Wed, Jun 10, any time? Result entry opens at the start of the day, New York time. Both players get a notification."
    );
    await confirmStep(user, "Save agreed time");
    expect(await screen.findByText("Agreed time saved: Wed, Jun 10, any time. Both players were notified.")).toBeTruthy();
    expect(sentRequests(fetchMock, "PUT")).toEqual([
      [
        "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
        { agreed_match_date: "2026-06-10", agreed_match_time_at: null }
      ]
    ]);
  });

  it("refuses a skipped hour, clears the time as its own action, and names the picked day's zone (#737)", async () => {
    // A winter day, so a date's own zone can differ from today's. The match's week, Mar 7-13, 2026, has the spring
    // clock change on Sun, Mar 8; its agreed time, Fri, Mar 13 at 5:00 PM, is after it, in EDT.
    vi.useFakeTimers({ now: new Date("2026-12-02T17:00:00Z"), toFake: ["Date"] });
    const schedule = buildScheduleEnvelope("published", "Planeswalker", "Member", "2026-03-13T21:00:00Z") as {
      schedule: { matches: Array<Record<string, unknown>>; rounds: Array<Record<string, unknown>> };
    };
    schedule.schedule.rounds[0].round_start_date = "2026-03-07";
    schedule.schedule.matches[0].round_start_date = "2026-03-07";
    const fetchMock = answerMatchPage({
      onRequest: (method) => (method === "PUT" ? jsonResponse(matchEnvelope(null)) : undefined),
      schedule
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    // Change time opens the picker while no result is entered.
    await user.click(await screen.findByRole("button", { name: "Change time" }));
    expect(pickedTime()).toEqual(["Friday, March 13", "17:00"]);
    // The picked day names its own zone, not today's EST.
    expect(screen.getByText("your time, EDT")).toBeTruthy();
    await user.click(dayButton("Saturday, March 7"));
    expect(screen.getByText("your time, EST")).toBeTruthy();
    await user.click(dayButton("Sunday, March 8"));
    typeTime("02:30");
    const refused = "2:30 AM doesn't exist on Sun, Mar 8 in EST because the clocks change. Pick another time.";
    expect(screen.getByText(refused)).toBeTruthy();
    // The message goes once another day or time is picked.
    await user.click(dayButton("Friday, March 13"));
    expect(screen.queryByText(refused)).toBeNull();
    typeTime("17:00");
    expect(sentRequests(fetchMock, "PUT")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Clear time" }));
    const clear = await findStepDialog("Clear time");
    expect(within(clear).getByText("Clear the agreed time? Result entry stays closed until a new one is set.")).toBeTruthy();
    expect(within(clear).getByRole("button", { name: "Keep time" })).toBeTruthy();
    await confirmStep(user, "Clear time");
    expect(await screen.findByText("Agreed time cleared.")).toBeTruthy();
    expect(sentRequests(fetchMock, "PUT")).toEqual([
      ["/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time", { agreed_match_time_at: null }]
    ]);
  });

  it("shows a bye as one short card, with no time, deck or result boxes (#739)", async () => {
    answerMatchPage({ schedule: withWeekOneBye(buildScheduleEnvelope("published")) });

    renderAt("/seasons/season-1/matches/match-bye");

    expect(await screen.findByRole("heading", { level: 2, name: "Draft Fan has a bye" })).toBeTruthy();
    expect(screen.getByText("Week 1 · Sat, Jun 6 – Fri, Jun 12")).toBeTruthy();
    expect(screen.getByText(/^No match, time or result this week\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to season" })).toBeTruthy();
    for (const name of ["Match time", "Decks", "Result", "Deck used"]) {
      expect(screen.queryByRole("region", { name })).toBeNull();
    }
    expect(screen.queryByRole("radiogroup", { name: "Day" })).toBeNull();
    expect(screen.queryByText(/Agreed time/)).toBeNull();
  });

  it("shows a playoff match's round and dates, its status from its result, and the panel to a commissioner (#736, #739)", async () => {
    const bracket = playoffBracketEnvelope() as { playoff_bracket: { matches: Array<Record<string, unknown>> } };
    bracket.playoff_bracket.matches[0].result_status = "dispute";
    answerMatchPage({
      bracket,
      result: withResult(
        matchResultEnvelope(
          "disputed",
          [
            resultSubmissionEnvelope(null),
            memberEntry({ kind: "dispute", player_one_game_wins: null, player_two_game_wins: null, winner_user_id: null })
          ],
          "match-5"
        )
      ),
      role: "commissioner"
    });

    renderAt("/seasons/season-1/matches/match-5");

    const band = await findBand("Commissioner vs Member");
    expect(within(band).getByText("Championship").parentElement?.textContent).toBe("Championship · Sat, Sep 12 – Fri, Sep 18");
    expect(within(band).getByText("You · Seed 1")).toBeTruthy();
    expect(await within(band).findByText("Disputed")).toBeTruthy();
    expect(await screen.findByRole("region", { name: "Commissioner" })).toBeTruthy();
  });

  it("names a playoff player still to come To be decided (#739)", async () => {
    const bracket = playoffBracketEnvelope() as { playoff_bracket: { matches: Array<Record<string, unknown>> } };
    bracket.playoff_bracket.matches[0].player_two_user_id = null;
    bracket.playoff_bracket.matches[0].player_two_seed_number = null;
    answerMatchPage({ bracket });

    renderAt("/seasons/season-1/matches/match-5");

    const band = await findBand("Commissioner vs To be decided");
    expect(within(band).getByText("Waiting for a player")).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Match time" })).getByText("Agreed time").nextElementSibling?.textContent
    ).toBe("Set once both players are known");
    expect(screen.queryByRole("radiogroup", { name: "Day" })).toBeNull();
  });

  // The bracket says which match feeds an empty slot (#739): its winner, or its loser for the third-place match.
  function bracketWithFeeder(
    feeds: "loser" | "winner",
    sourcePlayers: [string | null, string | null] = ["user-1", "user-2"]
  ): unknown {
    const bracket = playoffBracketEnvelope() as { playoff_bracket: { matches: Array<Record<string, unknown>> } };
    const target = bracket.playoff_bracket.matches[0];
    target.player_two_user_id = null;
    target.player_two_seed_number = null;
    if (feeds === "loser") {
      target.label = "Third place";
      target.bracket_stage = "placement";
    }
    bracket.playoff_bracket.matches.push({
      ...target,
      id: "playoff-match-2",
      round_number: 1,
      match_number: 1,
      label: "Semifinal 1",
      bracket_stage: "semifinal",
      match_id: "match-6",
      player_one_user_id: sourcePlayers[0],
      player_two_user_id: sourcePlayers[1],
      winner_to_match_id: feeds === "winner" ? "playoff-match-1" : null,
      winner_to_slot: feeds === "winner" ? "player_two" : null,
      loser_to_match_id: feeds === "loser" ? "playoff-match-1" : null,
      loser_to_slot: feeds === "loser" ? "player_two" : null
    });
    return bracket;
  }

  it.each([
    ["winner", "Winner of Commissioner vs Member"],
    ["loser", "Loser of Commissioner vs Member"]
  ] as const)("names a playoff slot fed by a match's %s after that match (#739)", async (feeds, slotName) => {
    answerMatchPage({ bracket: bracketWithFeeder(feeds) });

    renderAt("/seasons/season-1/matches/match-5");

    const band = await findBand(`Commissioner vs ${slotName}`);
    expect(within(band).getByText(slotName)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: `Commissioner vs ${slotName}` })).toBeTruthy();
  });

  it("keeps To be decided for a slot whose feeding match has no players yet (#739)", async () => {
    answerMatchPage({ bracket: bracketWithFeeder("winner", [null, "user-2"]) });

    renderAt("/seasons/season-1/matches/match-5");

    expect(await findBand("Commissioner vs To be decided")).toBeTruthy();
    expect(screen.queryByText(/^Winner of/)).toBeNull();
  });

  it("shows loading lines, then a load error with Try again and Back to season (#734)", async () => {
    let attempts = 0;
    answerMatchPage({
      onRequest: (_method, path) => {
        if (path !== "/seasons/season-1") {
          return undefined;
        }
        attempts += 1;
        return attempts === 1 ? jsonResponse({ error: { code: "server_error", message: "Boom" } }, { status: 500 }) : undefined;
      }
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByText("Loading match…")).toBeTruthy();
    const failed = await screen.findByText("We couldn't load this match.");
    // The mockups' error icon is a circled "!" (#790).
    expect(failed.closest(".psl-match-inline")?.querySelector("svg.lucide-circle-alert")).toBeTruthy();
    expect(failed.closest(".psl-match-inline")?.querySelector("svg.lucide-triangle-alert")).toBeNull();
    expect(screen.getByRole("link", { name: "Back to season" }).getAttribute("href")).toBe("/seasons/season-1");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await findBand()).toBeTruthy();
  });

  it("says a match missing from the schedule may have been replaced (#734)", async () => {
    answerMatchPage();

    renderAt("/seasons/season-1/matches/match-gone");

    expect(await screen.findByText("This match isn't in Friday Sealed's schedule. It may have been replaced.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to season" })).toBeTruthy();
  });

  // The first GET /result answers only when the test releases it, with the answer the test gives (#780 R1).
  function holdFirstResultRead(): (answer: Response) => Promise<void> {
    let release: (answer: Response) => void = () => undefined;
    const held = new Promise<Response>((resolve) => {
      release = resolve;
    });
    let isHeld = true;
    const pageFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (isHeld && String(input).endsWith("/result") && (init?.method ?? "GET") === "GET") {
        isHeld = false;
        return held;
      }
      return pageFetch(input, init);
    }) as typeof fetch;
    return async (answer) => {
      await act(async () => {
        release(answer);
        await held;
      });
    };
  }

  const MANAGER_ACTIONS = ["Save corrected result", "Record forfeit", "Reset result", "Cancel match"];

  // Which of these buttons the page shows.
  function shownButtons(names: string[]): string[] {
    return names.filter((name) => screen.queryByRole("button", { name }) !== null);
  }

  // The tab coming back brings the page up to date (#735).
  function refocus() {
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
  }

  function failedRead(): Response {
    return jsonResponse({ error: { code: "server_error", message: "Boom" } }, { status: 500 });
  }

  it("keeps a commissioner's result actions, the status and the steps off until the result reads, then applies its lock (#780)", async () => {
    const reason = "Regular-season results can't change once the playoff bracket is published.";
    const fetchMock = answerMatchPage({ role: "commissioner" });
    const release = holdFirstResultRead();

    renderAt("/seasons/season-1/matches/match-1");

    const panel = await screen.findByRole("region", { name: "Commissioner" });
    expect(within(panel).getByText("The result actions show once the result loads.")).toBeTruthy();
    expect(shownButtons(MANAGER_ACTIONS)).toEqual([]);
    expect(matchChip()).toBeUndefined();
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();

    await release(
      jsonResponse(withResult(matchResultEnvelope("confirmed", [resultSubmissionEnvelope(null)]), {}, reason))
    );

    expect(await screen.findAllByText(reason)).toHaveLength(2);
    expect(shownButtons([...MANAGER_ACTIONS, "Change time"])).toEqual([]);
    expect(matchChip()).toBe("Final");
    expect(sentRequests(fetchMock, "POST")).toEqual([]);
  });

  it("shows a commissioner no status or result actions after a failed read, and Try again warns before replacing the final result (#780)", async () => {
    let reads = 0;
    const fetchMock = answerMatchPage({
      onRequest: (method, path) => {
        if (method !== "GET" || !path.endsWith("/result")) {
          return undefined;
        }
        reads += 1;
        return reads === 1 ? failedRead() : undefined;
      },
      result: withResult(matchResultEnvelope("confirmed", [resultSubmissionEnvelope(null)])),
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const result = await screen.findByRole("region", { name: "Result" });
    expect(await within(result).findByText("We couldn't load this match result.")).toBeTruthy();
    expect(matchChip()).toBeUndefined();
    expect(shownButtons([...MANAGER_ACTIONS, "Change time", "Submit result"])).toEqual([]);
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Commissioner" })).getByText("The result actions show once the result loads.")
    ).toBeTruthy();

    await user.click(within(result).getByRole("button", { name: "Try again" }));
    expect(await within(await findBand()).findByText("Final")).toBeTruthy();
    const panel = screen.getByRole("region", { name: "Commissioner" });
    await user.click(within(within(panel).getByRole("group", { name: "Correction winner" })).getByRole("radio", { name: "Member" }));
    await user.click(within(within(panel).getByRole("group", { name: "Correction score" })).getByRole("radio", { name: "2–0" }));
    await user.click(within(panel).getByRole("button", { name: "Save corrected result" }));
    expect(
      within(await findStepDialog("Replace result")).getByText("Replace the final result (Planeswalker won 2–1) with Member won 2–0?")
    ).toBeTruthy();
    expect(sentRequests(fetchMock, "POST")).toEqual([]);
  });

  it("shows a player no steps or status until the result reads, no Change time after a failed read, and the result form once an empty result reads (#780)", async () => {
    const fetchMock = answerMatchPage();
    const release = holdFirstResultRead();
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const result = await screen.findByRole("region", { name: "Result" });
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    // A time can still be typed while the result loads (#737).
    expect(shownButtons(["Change time", "Submit result"])).toEqual(["Change time"]);
    expect(matchChip()).toBeUndefined();

    await release(failedRead());
    expect(await within(result).findByText("We couldn't load this match result.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(shownButtons(["Change time", "Submit result"])).toEqual([]);
    expect(matchChip()).toBeUndefined();

    await user.click(within(result).getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Submit result" })).toBeTruthy();
    expect(matchChip()).toBe("Waiting for a result");
    expect(screen.getByRole("list", { name: "Steps" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Change time" })).toBeTruthy();
    expect(sentRequests(fetchMock, "POST")).toEqual([]);
  });

  it("lets a player pick a first agreed time while the result loads (#780)", async () => {
    answerMatchPage({ agreedAt: null });
    const release = holdFirstResultRead();

    renderAt("/seasons/season-1/matches/match-1");

    fireEvent.click(await screen.findByRole("radio", { name: "Wednesday, June 10" }));
    await release(noResultResponse());
    await waitFor(() => expect(matchChip()).toBe("Time not set"));
    expect(pickedTime()).toEqual(["Wednesday, June 10", "Just the day"]);
  });

  it("lets a player who just submitted edit, then Stay or Leave without saving, with no result-changed warning (#780)", async () => {
    answerMatchPage({
      onRequest: (method, path) =>
        method === "POST" && path.endsWith("/matches/match-1/result")
          ? jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope("Close games.")]))
          : undefined
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("radio", { name: /^Planeswalker/ }));
    await user.click(screen.getByRole("radio", { name: "2–0" }));
    await user.click(screen.getByRole("button", { name: "Submit result" }));
    await confirmStep(user, "Submit result");
    expect(await screen.findByText("Result submitted.")).toBeTruthy();

    await user.click(await screen.findByRole("button", { name: "Edit result" }));
    await user.click(screen.getByRole("radio", { name: "2–1" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
    expect((screen.getByRole("radio", { name: "2–1" }) as HTMLInputElement).checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    expect(await screen.findByRole("button", { name: "Edit result" })).toBeTruthy();
    expect(screen.queryByText("This result changed. Review its current status.")).toBeNull();
  });

  // The schedule says a result is entered, as it does while an entry waits (#780 R8).
  function enteredSchedule(playerOne = "Planeswalker", playerTwo = "Member"): unknown {
    const schedule = buildScheduleEnvelope("published", playerOne, playerTwo) as {
      schedule: { matches: Array<Record<string, unknown>> };
    };
    schedule.schedule.matches[0].result_summary = {
      status: "entered",
      winner_user_id: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      display_text: "Awaiting confirmation"
    };
    return schedule;
  }

  it("keeps a Save agreed time step open after the player withdrew their result, and shows the empty result as it is (#780)", async () => {
    const fetchMock = answerMatchPage({
      onRequest: (method, path) =>
        method === "DELETE" && path.includes("/matches/match-1/result?entry_version=")
          ? jsonResponse(matchResultEnvelope("pending"))
          : method === "PUT"
            ? jsonResponse(matchEnvelope("2026-06-07T21:00:00Z"))
            : undefined,
      result: withResult(matchResultEnvelope("pending", [resultSubmissionEnvelope("Close games.")])),
      schedule: enteredSchedule()
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Withdraw" }));
    await confirmStep(user, "Withdraw result");
    expect(await screen.findByText("Result withdrawn.")).toBeTruthy();
    // The withdrawal emptied the result; the schedule's older "entered" doesn't count for a player (#780 R8).
    expect(within(resultPanel()).getByText("Not entered")).toBeTruthy();
    expect(screen.queryByText("Entered")).toBeNull();
    expect(screen.queryByText(/Waiting for the other player to confirm|Result entered/)).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Enter the result" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Submit result" })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Change time" }));
    typeTime("17:00");
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await confirmStep(user, "Save agreed time");
    expect(await screen.findByText(/^Agreed time saved:/)).toBeTruthy();
    expect(screen.queryByText("This result changed. Review its current status.")).toBeNull();
    expect(sentRequests(fetchMock, "PUT")).toHaveLength(1);
  });

  it.each([
    { change: "a correction to the final score", lockedReason: null, fields: { player_two_game_wins: 0 } },
    { change: "a new lock", lockedReason: "This playoff result can't change once a later match has started.", fields: {} }
  ])("closes an open Reset result step, unsent, when a refresh shows $change (#780)", async ({ fields, lockedReason }) => {
    const final = matchResultEnvelope("confirmed", [resultSubmissionEnvelope(null)]);
    let shown = withResult(final);
    const fetchMock = answerMatchPage({
      onRequest: (method, path) => (method === "GET" && path.endsWith("/result") ? jsonResponse(shown) : undefined),
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Reset result" }));
    await findStepDialog("Reset result");
    shown = withResult(final, fields, lockedReason);
    refocus();

    expect(await screen.findByText("This result changed. Review its current status.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sentRequests(fetchMock, "POST")).toEqual([]);
  });

  it("keeps an open Reset result step through a refresh that changes nothing (#780)", async () => {
    let reads = 0;
    const fetchMock = answerMatchPage({
      onRequest: (method, path) => {
        if (method === "GET" && path.endsWith("/result")) {
          reads += 1;
          return jsonResponse(withResult(matchResultEnvelope("confirmed", [resultSubmissionEnvelope(null)])));
        }
        return method === "POST" && path.endsWith("/result/reset") ? jsonResponse(matchResultEnvelope("pending")) : undefined;
      },
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Reset result" }));
    await findStepDialog("Reset result");
    refocus();
    await waitFor(() => expect(reads).toBe(2));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    await confirmStep(user, "Reset result");

    expect(await screen.findByText("Result reset.")).toBeTruthy();
    expect(sentRequests(fetchMock, "POST")).toEqual([["/api/v1/seasons/season-1/matches/match-1/result/reset", null]]);
    expect(screen.queryByText("This result changed. Review its current status.")).toBeNull();
  });

  it("closes an open Clear time step, unsent, when the agreement changes meanwhile, and says so (#780)", async () => {
    let agreedAt = "2026-06-07T20:00:00Z";
    const fetchMock = answerMatchPage({
      onRequest: (method, path) =>
        method === "GET" && path.startsWith("/seasons/season-1/schedule?")
          ? jsonResponse(buildScheduleEnvelope("published", "Planeswalker", "Member", agreedAt))
          : undefined
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    await user.click(screen.getByRole("button", { name: "Clear time" }));
    await findStepDialog("Clear time");
    agreedAt = "2026-06-09T22:00:00Z";
    refocus();

    expect(await screen.findByText("The agreed time changed. Check it before you change it.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    // The match is ahead again, so its agreed card shows the new time.
    expect(within(screen.getByRole("region", { name: "Match time" })).getByText("Tue, Jun 9 at 6:00 PM EDT")).toBeTruthy();
    expect(document.activeElement?.id).toBe("match-result-heading");
    expect(sentRequests(fetchMock, "PUT")).toEqual([]);
  });

  it("closes an open Save agreed time step, unsent, when a result is entered meanwhile (#780)", async () => {
    let shown: unknown = { result: null, locked_reason: null };
    const fetchMock = answerMatchPage({
      onRequest: (method, path) => (method === "GET" && path.endsWith("/result") ? jsonResponse(shown) : undefined)
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    typeTime("17:00");
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await findStepDialog("Save agreed time");
    shown = withResult(matchResultEnvelope("pending", [memberEntry()]));
    refocus();

    expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      within(screen.getByRole("region", { name: "Match time" })).getByText("The time is fixed once a result is entered.")
    ).toBeTruthy();
    expect(sentRequests(fetchMock, "PUT")).toEqual([]);
  });

  it("closes a Save agreed time step the server refused because a result fixed the time, so it can't be sent again (#780)", async () => {
    let shown: unknown = { result: null, locked_reason: null };
    const fetchMock = answerMatchPage({
      onRequest: (method, path) => {
        if (method === "GET" && path.endsWith("/result")) {
          return jsonResponse(shown);
        }
        if (method !== "PUT") {
          return undefined;
        }
        shown = withResult(matchResultEnvelope("pending", [memberEntry()]));
        return jsonResponse(
          { error: { code: "agreed_time_fixed", message: "The match time can't change once a result is entered." } },
          { status: 422 }
        );
      }
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    typeTime("17:00");
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await confirmStep(user, "Save agreed time");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Match time" })).getByText("The time is fixed once a result is entered.")
    ).toBeTruthy();
    expect(sentRequests(fetchMock, "PUT")).toHaveLength(1);
  });

  it("keeps a Save agreed time step open after a failure the player can retry, with the typed time (#780)", async () => {
    let puts = 0;
    const fetchMock = answerMatchPage({
      onRequest: (method) => {
        if (method !== "PUT") {
          return undefined;
        }
        puts += 1;
        return puts === 1 ? failedRead() : jsonResponse(matchEnvelope("2026-06-07T21:00:00Z"));
      }
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    typeTime("17:00");
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await confirmStep(user, "Save agreed time");
    expect(await within(await findStepDialog("Save agreed time")).findByRole("alert")).toBeTruthy();
    expect(pickedTime()[1]).toBe("17:00");
    await confirmStep(user, "Save agreed time");
    expect(await screen.findByText(/^Agreed time saved:/)).toBeTruthy();
    expect(sentRequests(fetchMock, "PUT")).toHaveLength(2);
  });

  it.each([
    { outcome: "cancelled", agreedAt: "2026-06-07T20:00:00Z", chip: "Cancelled" },
    { outcome: "cancelled", agreedAt: null, chip: "Cancelled" },
    { outcome: "forfeit", agreedAt: "2026-06-07T20:00:00Z", chip: "Forfeit" },
    { outcome: "forfeit", agreedAt: null, chip: "Forfeit" }
  ] as const)("shows a player no steps on a $outcome match, agreed time $agreedAt (#780)", async ({ agreedAt, chip, outcome }) => {
    answerMatchPage({ agreedAt, result: withResult(matchResultEnvelope(outcome)) });

    renderAt("/seasons/season-1/matches/match-1");

    await waitFor(() => expect(matchChip()).toBe(chip));
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(document.querySelector("[aria-current='step']")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Day" })).toBeNull();
  });

  it.each([
    {
      action: "Cancel match",
      agreedAt: null,
      endpoint: "cancel",
      pick: false,
      saved: matchResultEnvelope("cancelled"),
      toast: "Match cancelled."
    },
    {
      action: "Record forfeit",
      agreedAt: "2026-06-07T20:00:00Z",
      endpoint: "forfeit",
      pick: true,
      saved: matchResultEnvelope("forfeit"),
      toast: "Forfeit recorded."
    }
  ])("drops a commissioner's own steps once they $action on their match (#780)", async ({ action, agreedAt, endpoint, pick, saved, toast }) => {
    answerMatchPage({
      agreedAt,
      onRequest: (method, path) => (method === "POST" && path.endsWith(`/result/${endpoint}`) ? jsonResponse(saved) : undefined),
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    expect(await screen.findByRole("list", { name: "Steps" })).toBeTruthy();
    const panel = await screen.findByRole("region", { name: "Commissioner" });
    if (pick) {
      await user.selectOptions(within(panel).getByLabelText("Forfeit winner"), "user-2");
    }
    await user.click(await within(panel).findByRole("button", { name: action }));
    await confirmStep(user, action);
    expect(await screen.findByText(toast)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
    expect(document.querySelector("[aria-current='step']")).toBeNull();
  });

  it("warns before leaving with a forfeit winner picked, and not once the forfeit is recorded (#780)", async () => {
    answerMatchPage({
      onRequest: (method, path) =>
        method === "POST" && path.endsWith("/result/forfeit") ? jsonResponse(matchResultEnvelope("forfeit")) : undefined,
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const panel = await screen.findByRole("region", { name: "Commissioner" });
    await user.selectOptions(await within(panel).findByLabelText("Forfeit winner"), "user-2");
    await user.click(within(await findBand()).getByRole("link", { name: "Back to season" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
    expect((within(panel).getByLabelText("Forfeit winner") as HTMLSelectElement).value).toBe("user-2");

    await user.click(within(panel).getByRole("button", { name: "Record forfeit" }));
    await confirmStep(user, "Record forfeit");
    expect(await screen.findByText("Forfeit recorded.")).toBeTruthy();
    await waitFor(() => expect(currentUnsavedChanges()).toBeNull());
  });

  it("shows a commissioner who isn't playing an empty result once they reset an entered match (#780)", async () => {
    answerMatchPage({
      onRequest: (method, path) =>
        method === "POST" && path.endsWith("/result/reset") ? jsonResponse(matchResultEnvelope("pending")) : undefined,
      result: withResult(matchResultEnvelope("pending", [memberEntry({ user_id: "user-2", winner_user_id: "user-2" })])),
      role: "commissioner",
      schedule: (() => {
        const schedule = enteredSchedule("Member", "Rival") as { schedule: { matches: Array<Record<string, unknown>> } };
        schedule.schedule.matches[0].player_one = { id: "user-2", username: "member", display_name: "Member" };
        schedule.schedule.matches[0].player_two = { id: "user-3", username: "rival", display_name: "Rival" };
        return schedule;
      })()
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await user.click(await screen.findByRole("button", { name: "Reset result" }));
    await confirmStep(user, "Reset result");
    expect(await screen.findByText("Result reset.")).toBeTruthy();
    expect(within(resultPanel()).getByText("Not entered")).toBeTruthy();
    expect(within(resultPanel()).getByText("No result entered yet.")).toBeTruthy();
    expect(screen.queryByText(/Waiting for the other player to confirm|Result entered/)).toBeNull();
    expect(screen.getByRole("button", { name: "Reset result" })).toBeTruthy();
  });

  it.each([
    { retry: "an entered result", answer: () => withResult(matchResultEnvelope("pending", [memberEntry()])) },
    { retry: "an empty result", answer: () => ({ result: null, locked_reason: null }) }
  ])("sends no change to a saved time until the result reads, then follows $retry (#780)", async ({ answer, retry }) => {
    const fetchMock = answerMatchPage({
      onRequest: (method, path) =>
        method === "PUT"
          ? jsonResponse(matchEnvelope("2026-06-07T21:00:00Z"))
          : method === "GET" && path.endsWith("/result")
            ? jsonResponse(answer())
            : undefined
    });
    const release = holdFirstResultRead();
    const user = userEvent.setup();
    const sendButtons = () =>
      ["Save agreed time", "Clear time"].map((name) => (screen.getByRole("button", { name }) as HTMLButtonElement).disabled);

    renderAt("/seasons/season-1/matches/match-1");

    // A time can be typed while the result loads, but not sent: an entered result may have fixed it.
    await user.click(await screen.findByRole("button", { name: "Change time" }));
    typeTime("17:00");
    expect(sendButtons()).toEqual([true, true]);
    expect(screen.getByText("You can save it once the result loads.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear time" }));
    fireEvent.submit(screen.getByLabelText("Other time").closest("form") as HTMLFormElement);
    expect(screen.queryByRole("dialog")).toBeNull();

    await release(failedRead());
    expect(await screen.findByText("We couldn't load this match result.")).toBeTruthy();
    expect(pickedTime()[1]).toBe("17:00");
    expect(sendButtons()).toEqual([true, true]);
    fireEvent.click(screen.getByRole("button", { name: "Clear time" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sentRequests(fetchMock, "PUT")).toEqual([]);

    await user.click(within(resultPanel()).getByRole("button", { name: "Try again" }));
    if (retry === "an entered result") {
      expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Save agreed time" })).toBeNull();
      expect(
        within(screen.getByRole("region", { name: "Match time" })).getByText("The time is fixed once a result is entered.")
      ).toBeTruthy();
      expect(sentRequests(fetchMock, "PUT")).toEqual([]);
    } else {
      await waitFor(() => expect(sendButtons()).toEqual([false, false]));
      await user.click(screen.getByRole("button", { name: "Save agreed time" }));
      await confirmStep(user, "Save agreed time");
      expect(await screen.findByText(/^Agreed time saved:/)).toBeTruthy();
      expect(sentRequests(fetchMock, "PUT")).toHaveLength(1);
    }
  });

  it("closes a Save agreed time step whose save failed after a result fixed the time, so it can't be sent again (#780)", async () => {
    let shown: unknown = { result: null, locked_reason: null };
    const fetchMock = answerMatchPage({
      onRequest: (method, path) =>
        method === "PUT"
          ? jsonResponse({ code: "service_unavailable" }, { status: 503 })
          : method === "GET" && path.endsWith("/result")
            ? jsonResponse(shown)
            : undefined
    });
    // The save answers only when the test lets it.
    let answerSave: () => void = () => undefined;
    const saveHeld = new Promise<void>((resolve) => {
      answerSave = resolve;
    });
    const pageFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") {
        await saveHeld;
      }
      return pageFetch(input, init);
    }) as typeof fetch;
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    await waitFor(() => expect(matchChip()).toBe("Waiting for a result"));
    await user.click(screen.getByRole("button", { name: "Change time" }));
    typeTime("17:00");
    await user.click(screen.getByRole("button", { name: "Save agreed time" }));
    await confirmStep(user, "Save agreed time");
    // While the save runs, a refresh shows an entry: the time is fixed now.
    shown = withResult(matchResultEnvelope("pending", [memberEntry()]));
    refocus();
    expect(await screen.findByRole("button", { name: "Confirm result" })).toBeTruthy();
    await act(async () => {
      answerSave();
      await saveHeld;
    });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(
      within(screen.getByRole("region", { name: "Match time" })).getByText("The time is fixed once a result is entered.")
    ).toBeTruthy();
    expect(sentRequests(fetchMock, "PUT")).toHaveLength(1);
  });

  it("lets go of a commissioner's hidden forfeit pick when their own answer's reload locks the result (#780)", async () => {
    const reason = "Regular-season results can't change once the playoff bracket is published.";
    let shown: unknown = withResult(matchResultEnvelope("pending", [memberEntry()]));
    let reads = 0;
    answerMatchPage({
      onRequest: (method, path) => {
        if (method === "GET" && path.endsWith("/result")) {
          reads += 1;
          return jsonResponse(shown);
        }
        if (method !== "POST" || !path.endsWith("/result/confirm")) {
          return undefined;
        }
        shown = withResult(matchResultEnvelope("pending", [memberEntry()]), {}, reason);
        return jsonResponse(
          { error: { code: "result_entry_changed", message: "The result was changed. Check it again." } },
          { status: 409 }
        );
      },
      role: "commissioner"
    });
    const user = userEvent.setup();

    renderAt("/seasons/season-1/matches/match-1");

    const panel = await screen.findByRole("region", { name: "Commissioner" });
    await user.selectOptions(await within(panel).findByLabelText("Forfeit winner"), "user-2");
    await waitFor(() => expect(currentUnsavedChanges()).not.toBeNull());
    await user.click(screen.getByRole("button", { name: "Confirm result" }));
    await confirmStep(user, "Confirm result");

    expect(await screen.findAllByText(reason)).toHaveLength(2);
    expect(within(panel).queryByLabelText("Forfeit winner")).toBeNull();
    // Nothing left to save: leaving doesn't warn, and the page still catches up.
    await waitFor(() => expect(currentUnsavedChanges()).toBeNull());
    const readsBefore = reads;
    refocus();
    await waitFor(() => expect(reads).toBeGreaterThan(readsBefore));
  });

  it("lays the page out for phones: one column, full-width buttons and short step names (#733)", () => {
    const styles = readFileSync("src/styles/app.css", "utf-8").replace(/\r\n/g, "\n");
    expect(seasonPageCssRule(".psl-match-grid")).toMatch(/grid-template-columns: minmax\(0, 1fr\) 360px;/);
    const phoneBlocks = styles.split("@media screen and (max-width: 768px)").slice(1).join("");
    for (const selector of [".psl-match-grid", ".psl-text-long", ".psl-text-short", ".psl-match-actions .button"]) {
      expect(phoneBlocks, selector).toContain(selector);
    }
  });

  it("takes every color of the match page from the theme (#733)", () => {
    const matchRules = cssRules().filter((rule) => /\.psl-match-/.test(rule.selector));
    expect(matchRules.length).toBeGreaterThan(10);
    for (const rule of matchRules) {
      expect(rule.body, rule.selector).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
    }
  });

  describe("going straight to another match (#881)", () => {
    const FIRST_MATCH = "/seasons/season-1/matches/match-1";
    const SECOND_MATCH = "/seasons/season-1/matches/match-2";

    // The first match's save answers, once each way.
    const SAVE_ANSWERS: Array<[string, () => Response]> = [
      ["accepted", () => jsonResponse(matchEnvelope("2026-06-07T21:00:00Z"))],
      [
        "refused",
        () =>
          jsonResponse(
            { error: { code: "agreed_time_fixed", message: "The match time can't change once a result is entered." } },
            { status: 422 }
          )
      ]
    ];

    // How this tab hears its own announcements: on BroadcastChannel, or through the storage fallback without it.
    const TAB_CHANNELS: Array<[string, () => void]> = [
      ["on BroadcastChannel", () => undefined],
      [
        "without BroadcastChannel",
        () => {
          vi.stubGlobal("BroadcastChannel", undefined);
          onTestFinished(() => void vi.unstubAllGlobals());
        }
      ]
    ];

    // From now on, requests with this method wait. The returned call lets them answer and, inside act, waits for their
    // answers and for the page to read them.
    function holdRequests(method: string): () => Promise<void> {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const answers: Promise<Response>[] = [];
      const pageFetch = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        if ((init?.method ?? "GET") !== method) {
          return pageFetch(input, init);
        }
        const answer = held.then(() => pageFetch(input, init));
        answers.push(answer);
        return answer;
      }) as typeof fetch;
      return () =>
        act(async () => {
          release();
          await Promise.all(answers);
          // The page reads each answer's body in the microtasks after it: one task more lets them all run.
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
    }

    async function leaveWithoutSaving(user: ReturnType<typeof userEvent.setup>) {
      await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    }

    // Sends a 5:00 PM agreed time for the first match.
    async function saveTimeOnFirstMatch(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByRole("button", { name: "Change time" }));
      typeTime("17:00");
      await user.click(screen.getByRole("button", { name: "Save agreed time" }));
      await confirmStep(user, "Save agreed time");
    }

    async function findWeek(week: string) {
      expect(within(await findBand()).getByText(new RegExp(`^${week}`))).toBeTruthy();
    }

    function matchTimeShown(): string | null {
      return screen.getByRole("region", { name: "Match time" }).textContent;
    }

    function scheduleReads(fetchMock: ReturnType<typeof answerMatchPage>): number {
      return sentRequests(fetchMock, "GET").filter(([url]) => url.includes("/schedule?")).length;
    }

    it("shows the loading page, and none of the first match's buttons, until the second match loads", async () => {
      answerMatchPage({ schedule: twoWeekScheduleEnvelope() });
      const goTo = renderWithNavigation(FIRST_MATCH);
      expect(await screen.findByRole("button", { name: "Change time" })).toBeTruthy();
      const letSecondMatchLoad = holdRequests("GET");

      goTo(SECOND_MATCH);

      expect(await screen.findByText("Loading match…")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Planeswalker vs Member" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Change time" })).toBeNull();
      await letSecondMatchLoad();
      expect(within(await findBand()).getByText(/^Week 2/)).toBeTruthy();
    });

    it("does the same for a match in another season, and an open step of the first match goes with it", async () => {
      const fetchMock = answerMatchPage({
        onRequest: (_, path) =>
          path === "/seasons/season-2"
            ? jsonResponse(forSeasonTwo(seasonEnvelope("member", "scheduled"), "Friday Sealed", "Saturday Sealed"))
            : path.startsWith("/seasons/season-2/schedule?")
              ? jsonResponse(forSeasonTwo(buildScheduleEnvelope("published"), "Member", "Rival"))
              : undefined
      });
      const user = userEvent.setup();
      const goTo = renderWithNavigation(FIRST_MATCH);
      await user.click(await screen.findByRole("button", { name: "Change time" }));
      typeTime("17:00");
      await user.click(screen.getByRole("button", { name: "Save agreed time" }));
      await findStepDialog("Save agreed time");
      const letOtherSeasonLoad = holdRequests("GET");

      // The same match id, in season-2.
      goTo("/seasons/season-2/matches/match-1");
      await leaveWithoutSaving(user);

      expect(await screen.findByText("Loading match…")).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Planeswalker vs Member" })).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      await letOtherSeasonLoad();
      expect(await findBand("Planeswalker vs Rival")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(sentRequests(fetchMock, "PUT")).toEqual([]);
    });

    it.each(SAVE_ANSWERS)("leaves the second match's picker, error and address alone when the first match's save is %s after the move", async (_, answerSave) => {
      const fetchMock = answerMatchPage({
        onRequest: (method) => (method === "PUT" ? answerSave() : undefined),
        schedule: twoWeekScheduleEnvelope()
      });
      const letSaveAnswer = holdRequests("PUT");
      const paths: string[] = [];
      const user = userEvent.setup();
      const goTo = renderWithNavigation(FIRST_MATCH, (path) => paths.push(path));
      await saveTimeOnFirstMatch(user);

      // The save is still out when the player goes to their Week 2 match.
      goTo(SECOND_MATCH);
      await leaveWithoutSaving(user);
      await findWeek("Week 2");
      const shownBefore = matchTimeShown();
      const readsBefore = scheduleReads(fetchMock);
      await letSaveAnswer();

      // It went out for the first match, and changed nothing here, not even with a reload.
      expect(sentRequests(fetchMock, "PUT")).toEqual([
        ["/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time", { agreed_match_time_at: "2026-06-07T21:00:00.000Z" }]
      ]);
      expect(scheduleReads(fetchMock)).toBe(readsBefore);
      expect(currentUnsavedChanges()).toBeNull();
      expect(matchTimeShown()).toBe(shownBefore);
      expect(screen.queryByText("The match time can't change once a result is entered.")).toBeNull();
      expect(screen.queryByText(/^Agreed time saved/)).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(paths.at(-1)).toBe(SECOND_MATCH);
    });

    it.each(SAVE_ANSWERS)("keeps a time being typed on the second match when the first match's save is %s after the move", async (_, answerSave) => {
      answerMatchPage({
        onRequest: (method) => (method === "PUT" ? answerSave() : undefined),
        schedule: twoWeekScheduleEnvelope()
      });
      const letSaveAnswer = holdRequests("PUT");
      const user = userEvent.setup();
      const goTo = renderWithNavigation(FIRST_MATCH);
      await saveTimeOnFirstMatch(user);
      goTo(SECOND_MATCH);
      await leaveWithoutSaving(user);
      await findWeek("Week 2");
      await user.click(screen.getByRole("button", { name: "Change time" }));
      typeTime("19:15");
      const typed = pickedTime();

      await letSaveAnswer();

      expect(pickedTime()).toEqual(typed);
      expect(screen.queryByText("The match time can't change once a result is entered.")).toBeNull();
      // Week 2's own warning still guards the typed time.
      goTo(FIRST_MATCH);
      expect(within(await findLeaveDialog()).getByText("You have an unsaved agreed time. Leave without saving?")).toBeTruthy();
    });

    it.each(TAB_CHANNELS)("shows the saved time on the first match when the player came back to it before its save answered, %s", async (_, setUpChannel) => {
      setUpChannel();
      let firstMatchAgreedAt = "2026-06-07T20:00:00Z";
      answerMatchPage({
        onRequest: (method, path) =>
          method === "PUT"
            ? jsonResponse(matchEnvelope("2026-06-07T21:00:00Z"))
            : path.startsWith("/seasons/season-1/schedule?")
              ? jsonResponse(twoWeekScheduleEnvelope(firstMatchAgreedAt))
              : undefined
      });
      const letSaveAnswer = holdRequests("PUT");
      const user = userEvent.setup();
      const goTo = renderWithNavigation(FIRST_MATCH);
      await saveTimeOnFirstMatch(user);
      goTo(SECOND_MATCH);
      await leaveWithoutSaving(user);
      await findWeek("Week 2");

      // Back on the first match, whose read answers before the save went through.
      goTo(FIRST_MATCH);
      await findWeek("Week 1");
      expect(within(screen.getByRole("region", { name: "Match time" })).getByText("Sun, Jun 7, 4:00 PM EDT")).toBeTruthy();
      firstMatchAgreedAt = "2026-06-07T21:00:00Z";
      await letSaveAnswer();

      // With no focus or visibility event, the save itself brings the time it set.
      expect(
        await within(screen.getByRole("region", { name: "Match time" })).findByText("Sun, Jun 7, 5:00 PM EDT")
      ).toBeTruthy();
    });

    describe("a result confirmed on the first match", () => {
      // The first match's result reads answer firstMatchResult, so a test can say when the confirm went through.
      let firstMatchResult: unknown;

      function answerWithPendingEntry() {
        firstMatchResult = withResult(matchResultEnvelope("pending", [memberEntry()]));
        return answerMatchPage({
          onRequest: (method, path) =>
            method === "POST" && path.endsWith("/matches/match-1/result/confirm")
              ? jsonResponse(matchResultEnvelope("confirmed", [memberEntry()]))
              : method === "GET" && path.endsWith("/matches/match-1/result")
                ? jsonResponse(firstMatchResult)
                : undefined,
          schedule: twoWeekScheduleEnvelope()
        });
      }

      async function confirmOnFirstMatch(user: ReturnType<typeof userEvent.setup>) {
        await user.click(await screen.findByRole("button", { name: "Confirm result" }));
        await confirmStep(user, "Confirm result");
      }

      function secondMatchReads(fetchMock: ReturnType<typeof answerMatchPage>): number {
        return sentRequests(fetchMock, "GET").filter(([url]) => url.includes("/matches/match-2/result") || url.includes("/schedule?"))
          .length;
      }

      it("leaves the second match alone, with no reload, when the confirm answers after the move", async () => {
        const fetchMock = answerWithPendingEntry();
        const letConfirmAnswer = holdRequests("POST");
        const user = userEvent.setup();
        const goTo = renderWithNavigation(FIRST_MATCH);
        await confirmOnFirstMatch(user);

        goTo(SECOND_MATCH);
        await findWeek("Week 2");
        expect(await screen.findByText("Not entered")).toBeTruthy();
        const shownBefore = screen.getByRole("main").textContent;
        const readsBefore = secondMatchReads(fetchMock);
        await letConfirmAnswer();

        expect(sentRequests(fetchMock, "POST").map(([url]) => url)).toEqual([
          "/api/v1/seasons/season-1/matches/match-1/result/confirm"
        ]);
        expect(secondMatchReads(fetchMock)).toBe(readsBefore);
        expect(screen.getByRole("main").textContent).toBe(shownBefore);
        expect(screen.queryByText("Result confirmed.")).toBeNull();
      });

      it.each(TAB_CHANNELS)("shows the confirmed result on the first match when the player came back to it before the confirm answered, %s", async (_, setUpChannel) => {
        setUpChannel();
        answerWithPendingEntry();
        const letConfirmAnswer = holdRequests("POST");
        const user = userEvent.setup();
        const goTo = renderWithNavigation(FIRST_MATCH);
        await confirmOnFirstMatch(user);
        goTo(SECOND_MATCH);
        await findWeek("Week 2");

        // Back on the first match, whose read answers before the confirm went through.
        goTo(FIRST_MATCH);
        await findWeek("Week 1");
        expect(await screen.findByRole("heading", { level: 2, name: "Member entered the result" })).toBeTruthy();
        firstMatchResult = withResult(matchResultEnvelope("confirmed", [memberEntry()]));
        await letConfirmAnswer();

        // With no focus or visibility event, the confirm itself brings the result it saved.
        expect(await screen.findByRole("heading", { level: 2, name: "How it was decided" })).toBeTruthy();
        expect(screen.queryByRole("heading", { level: 2, name: "Member entered the result" })).toBeNull();
      });
    });
  });

  describe("as its mockup (#792)", () => {
    const MATCH_PAGE = "/seasons/season-1/matches/match-1";
    const NO_OUTER_MARGIN: Look = [["margin", "margin-bottom"], "0"];

    function panel(name: string): HTMLElement {
      return screen.getByRole("region", { name });
    }

    function stepTexts(): Array<string | null> {
      return within(screen.getByRole("list", { name: "Steps" })).getAllByRole("listitem").map((step) => step.textContent);
    }

    // Planeswalker entered "Planeswalker won 2–0" and Member disputed it.
    function disputedResult(): unknown {
      return withResult(
        matchResultEnvelope("disputed", [
          resultSubmissionEnvelope("Close games."),
          memberEntry({
            kind: "dispute",
            note: "Game 3 never finished.",
            player_one_game_wins: null,
            player_two_game_wins: null,
            submitted_at: "2026-06-08T13:02:00Z",
            winner_user_id: null
          })
        ])
      );
    }

    const submittedDeck = (name: string, currentName: string | null) => ({
      season_deck_name: name,
      current_deck_name: currentName,
      card_count: 40,
      cards: []
    });

    // Member entered "Planeswalker won 2–1" and Planeswalker confirmed it the next day.
    function finalResult(fields: Record<string, unknown> = {}): unknown {
      return withResult(
        matchResultEnvelope("confirmed", [
          memberEntry({
            player_two_game_wins: 1,
            submitted_deck: submittedDeck("Boros Aggro", "Boros Rush"),
            winner_user_id: "user-1"
          }),
          resultSubmissionEnvelope(null, { id: "submission-3", kind: "confirm", submitted_at: "2026-06-08T13:02:00Z" })
        ]),
        { resolution_source: "player_confirm", ...fields }
      );
    }

    it("draws the band, the steps and the panels before the match in its sizes (2 to 7, 11 to 16)", async () => {
      answerMatchPage({ agreedAt: null });

      renderAt(MATCH_PAGE);

      const band = await findBand();
      const steps = await screen.findByRole("list", { name: "Steps" });
      const agree = panel("Agree a time with Member");
      const result = panel("Result");
      // 3, 34, 37: 16px between the parts, with no 24px of Bulma's under each box, and lines as tall as their font.
      const shell = part(document.body, ".psl-match-shell");
      expect(wrongLooks(shell, [["gap", "1rem"], ["line-height", "normal"]])).toEqual([]);
      expect(wrongLooks(part(shell, ".psl-match-grid"), [["gap", "1rem"]])).toEqual([]);
      expect(wrongLooks(part(shell, ".psl-match-column"), [["gap", "1rem"]])).toEqual([]);
      for (const box of [band, agree, panel("Match time"), panel("Decks")]) {
        expect(wrongLooks(box, [NO_OUTER_MARGIN]), box.getAttribute("aria-labelledby") ?? "").toEqual([]);
      }
      // 30, 31: the band and its players.
      expect(wrongLooks(band, [["padding", "0.875rem 1.125rem"], ["gap", "0.75rem"]])).toEqual([]);
      expect(wrongLooks(part(band, ".psl-match-faceoff"), [["gap", "1.125rem"]])).toEqual([]);
      expect(wrongLooks(part(band, ".psl-match-mid"), [["gap", "0.375rem"], ["min-width", "10.625rem"]])).toEqual([]);
      expect(wrongLooks(part(band, ".psl-match-player-name"), [["gap", "0.125rem"]])).toEqual([]);
      expect(wrongLooks(await within(band).findByText("You · 1st · 1–0"), [["font-size", "0.8125rem"]])).toEqual([]);
      expect(
        wrongLooks(part(band, ".psl-match-crumb"), [["font-size", "0.8125rem"], ["gap", "0.625rem"]])
      ).toEqual([]);
      // 2: the meta row.
      expect(
        wrongLooks(part(band, ".psl-match-meta"), [
          ["font-size", "0.8125rem"],
          ["gap", "0.5rem 1.125rem"],
          ["padding-top", "0.625rem"],
          ["border-top", "1px solid var(--border-color)"]
        ])
      ).toEqual([]);

      // 4, 5: the steps.
      const [now, next] = within(steps).getAllByRole("listitem");
      expect(
        wrongLooks(next, [
          ["padding", "0.625rem 0.875rem"],
          ["gap", "0.625rem"],
          ["font-size", "0.78125rem"],
          [["background", "background-color"], "color-mix(in srgb, var(--psl-surface) 70%, transparent)"]
        ])
      ).toEqual([]);
      expect(
        wrongLooks(now, [
          [
            ["background", "background-color"],
            "linear-gradient(135deg, var(--psl-chip-done-bg), color-mix(in srgb, var(--psl-surface) 90%, transparent))"
          ],
          ["box-shadow", "inset 0 -2px 0 var(--psl-gold)"]
        ])
      ).toEqual([]);
      expect(wrongLooks(part(next, "i"), [[["border", "border-color"], "1px solid var(--border-color-strong)"]])).toEqual([]);
      expect(wrongLooks(part(now, "i"), [["color", "var(--interactive-text)"]])).toEqual([]);
      expect(wrongLooks(part(now, "b"), [["font-size", "0.84375rem"], ["font-weight", "600"]])).toEqual([]);
      // The mockup's small is the browser's 5/6 of the step's 12.5px, set inline so its line keeps the step's height.
      expect(wrongLooks(part(now, "small"), [["font-size", "0.65125rem"]])).toEqual([]);
      expect(browserCascadedValue(part(now, "small"), "display")).toBeUndefined();

      // 6, 7, 11: the next step's panel.
      expect(
        wrongLooks(agree, [
          [["border-color", "border"], "var(--psl-gold)"],
          ["box-shadow", "inset 0 0 0 1px var(--psl-gold-soft)"],
          ["padding", "0"]
        ])
      ).toEqual([]);
      expect(
        wrongLooks(part(agree, ".psl-match-panel-head"), [["padding", "0.875rem 1.125rem 0.375rem"], ["gap", "0.625rem"]])
      ).toEqual([]);
      const title = within(agree).getByRole("heading");
      expect(
        wrongLooks(title, [
          ["font-size", "1.0625rem"],
          ["letter-spacing", "0.04em"],
          ["font-family", "var(--psl-font-display)"]
        ])
      ).toEqual([]);
      const lead = part(agree, ".psl-match-lead");
      expect(wrongLooks(lead, [["font-size", "0.875rem"], ["line-height", "1.5"], ["padding", "0 1.125rem"]])).toEqual([]);
      const foot = within(agree).getByText(
        "Only you and Member can set it. Either of you can change or clear it until a result is entered; Member gets a notification."
      );
      expect(
        wrongLooks(foot, [
          ["font-size", "0.78125rem"],
          ["padding", "0.75rem 1.125rem"],
          ["border-top", "1px solid var(--border-color)"]
        ])
      ).toEqual([]);

      // 12: the other panels' titles.
      for (const name of ["Result", "Match time", "Decks", "How results work"]) {
        const heading = within(panel(name)).getByRole("heading", { name });
        expect(wrongLooks(heading, [["font-size", "0.9375rem"], ["letter-spacing", "0.04em"]]), name).toEqual([]);
        expect(wrongLooks(heading.parentElement, [["padding", "0.75rem 1rem"]]), name).toEqual([]);
      }
      // 13: the facts.
      const facts = part(panel("Match time"), "dl");
      expect(wrongLooks(facts, [["padding", "0.25rem 1rem 0.75rem"]])).toEqual([]);
      expect(
        wrongLooks(facts.firstElementChild, [
          ["font-size", "0.84375rem"],
          ["padding", "0.4375rem 0"],
          ["border-bottom", "1px solid color-mix(in srgb, var(--accent-gold) 10%, transparent)"]
        ])
      ).toEqual([]);
      // 14: the lock box.
      const lock = part(result, ".psl-match-lock");
      expect(
        wrongLooks(lock, [
          ["font-size", "0.84375rem"],
          ["line-height", "1.45"],
          ["margin", "0.75rem 1rem 1rem"],
          ["padding", "0.75rem 0.875rem"],
          ["gap", "0.75rem"],
          ["border", "1px dashed var(--border-color-strong)"]
        ])
      ).toEqual([]);
      expect(part(lock, "svg").getAttribute("width")).toBe("16");
      // 16: How results work.
      expect(
        wrongLooks(part(panel("How results work"), "p"), [
          ["font-size", "0.8125rem"],
          ["line-height", "1.5"],
          ["padding", "0.25rem 1rem 0.875rem"]
        ])
      ).toEqual([]);
    });

    it("puts a flag on Enter the result, its score beside the deck, and says who sees the deck (17 to 21)", async () => {
      const decks = seasonDecksEnvelope() as { decks: Array<Record<string, unknown>> };
      const short = { ...decks.decks[0], id: "deck-2", name: "Borg Tempo", card_count: 0 };
      answerMatchPage({ decks: { decks: [...decks.decks, short] } });
      const user = userEvent.setup();

      renderAt(MATCH_PAGE);

      const enter = await screen.findByRole("region", { name: "Enter the result" });
      const flag = enter.querySelector(".psl-match-panel-head svg.lucide-flag");
      expect(flag?.getAttribute("width")).toBe("16");
      // The panel's own title says what its tag would.
      expect(shown(part(enter, ".psl-match-panel-head"))[0]).toBe("Enter the result");

      const deck = (await screen.findByLabelText("Deck played (optional)")) as HTMLSelectElement;
      const score = within(enter).getByRole("group", { name: /^Score/ });
      const pair = score.parentElement as HTMLElement;
      expect(pair.contains(deck)).toBe(true);
      expect(wrongLooks(pair, [["grid-template-columns", "repeat(2, minmax(0, 1fr))"], ["gap", "0.875rem"]])).toEqual([]);
      expect(wrongLooks(pair, [["grid-template-columns", "minmax(0, 1fr)"]], PHONE_VIEWPORT)).toEqual([]);

      await waitFor(() =>
        expect([...deck.options].map((option) => option.textContent)).toEqual(["No deck", "Week One Tempo", "Borg Tempo"])
      );
      const help = within(enter).getByText("Your Friday Sealed decks. Member sees it once the result is confirmed.");
      expect(wrongLooks(help, [["font-size", "0.75rem"]])).toEqual([]);
      expect(deck.getAttribute("aria-describedby")).toBe(help.id);
      // A deck under the minimum still says so (#756), after the help.
      await user.selectOptions(deck, "deck-2");
      const warning = within(enter).getByText("Borg Tempo has 0 of 40 cards. Enter it anyway, or pick No deck.");
      expect(deck.getAttribute("aria-describedby")).toBe(`${help.id} ${warning.id}`);

      expect(stepTexts().slice(0, 3)).toEqual([
        "✓Agree a timeTimeSun, Jun 7, 4:00 PM",
        "✓PlayPlayStarted 4:00 PM",
        "3Enter the resultResultEither of you"
      ]);
      // The winner cards, the score switch and the note box.
      expect(
        wrongLooks(part(enter, ".psl-match-winner-option"), [
          ["padding", "0.625rem 0.75rem"],
          ["font-size", "0.90625rem"],
          ["border", "1px solid var(--border-color-strong)"],
          ["background", "var(--field-bg)"]
        ])
      ).toEqual([]);
      const choice = part(score, "label");
      expect(wrongLooks(choice, [["padding", "0 1.25rem"], ["height", "2.375rem"], ["font-size", "0.9375rem"]])).toEqual([]);
      // Only the score shows; its radio keeps the keyboard and one focus ring (D-230).
      expect(wrongLooks(part(choice, "input"), [["position", "absolute"], ["opacity", "0"]])).toEqual([]);
      expect(wrongLooks(part(enter, "textarea"), [["font-size", "0.84375rem"], ["min-height", "3.875rem"]])).toEqual([]);
    });

    it("says only Started under Play for a date agreed without a time (21)", async () => {
      const schedule = buildScheduleEnvelope("published", "Planeswalker", "Member", null) as {
        schedule: { matches: Array<Record<string, unknown>> };
      };
      schedule.schedule.matches[0].agreed_match_date = "2026-06-07";
      answerMatchPage({ schedule });

      renderAt(MATCH_PAGE);

      await screen.findByRole("region", { name: "Enter the result" });
      expect(stepTexts().slice(0, 2)).toEqual(["✓Agree a timeTimeSun, Jun 7", "✓PlayPlayStarted"]);
    });

    it("flags the entry to answer, and trims it once the dispute is open, with no deck to pick (22 to 24)", async () => {
      answerMatchPage({ result: withResult(matchResultEnvelope("pending", [memberEntry()])) });
      const user = userEvent.setup();

      renderAt(MATCH_PAGE);

      const answer = await screen.findByRole("region", { name: "Member entered the result" });
      const entry = part(answer, ".psl-match-entry");
      expect(entry.textContent).toBe("Member entered · Sun, Jun 7, 4:30 PM EDTPlaneswalker won 2–0GG.");
      expect(entry.querySelector("svg.lucide-flag")).not.toBeNull();
      expect(entry.querySelector("svg.lucide-circle-check")).toBeNull();
      expect(
        wrongLooks(entry, [
          ["border", "1px solid var(--border-color-strong)"],
          ["padding", "0.75rem 0.875rem"],
          ["gap", "0.375rem"],
          ["background", "color-mix(in srgb, var(--surface-overlay) 50%, transparent)"]
        ])
      ).toEqual([]);
      expect(wrongLooks(part(entry, ".psl-match-entry-result"), [["font-size", "1.0625rem"]])).toEqual([]);
      expect(wrongLooks(answer, [[["border-color", "border"], "var(--psl-gold)"]])).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Dispute" }));
      expect(part(answer, ".psl-match-entry").textContent).toBe("Member enteredPlaneswalker won 2–0");
      expect(answer.querySelector(".psl-match-entry svg")).toBeNull();
      expect(screen.queryByLabelText("Deck you played (optional)")).toBeNull();
      // Only the panel that waits for an answer is gold.
      expect(wrongLooks(answer, [[["border-color", "border"], "var(--border-color-strong)"]])).toEqual([]);
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByLabelText("Deck you played (optional)")).toBeTruthy();
      expect(wrongLooks(answer, [[["border-color", "border"], "var(--psl-gold)"]])).toEqual([]);
    });

    it("still sends a deck picked before Dispute was opened, though the dispute shows no deck field (24)", async () => {
      const fetchMock = answerMatchPage({
        onRequest: (method, path) =>
          method === "POST" && path.endsWith("/result/dispute")
            ? jsonResponse(matchResultEnvelope("disputed", [memberEntry()]))
            : undefined,
        result: withResult(matchResultEnvelope("pending", [memberEntry()]))
      });
      const user = userEvent.setup();

      renderAt(MATCH_PAGE);

      const deck = (await screen.findByLabelText("Deck you played (optional)")) as HTMLSelectElement;
      await waitFor(() => expect(deck.options).toHaveLength(2));
      await user.selectOptions(deck, "deck-1");
      await user.click(screen.getByRole("button", { name: "Dispute" }));
      await user.click(screen.getByRole("button", { name: "Submit dispute" }));
      await confirmStep(user, "Submit dispute");
      expect(await screen.findByText("Dispute submitted.")).toBeTruthy();
      expect(sentRequests(fetchMock, "POST")[0][1]).toMatchObject({ season_deck_id: "deck-1" });
    });

    it("says what Cancel does in Edit result, and names a renamed deck both ways (25, 26)", async () => {
      answerMatchPage({
        result: withResult(
          matchResultEnvelope("pending", [resultSubmissionEnvelope("Close games.", { season_deck_name: "Boros Aggro" })])
        )
      });
      const user = userEvent.setup();

      renderAt(MATCH_PAGE);

      const waiting = await screen.findByRole("region", { name: "Result" });
      const edit = await screen.findByRole("button", { name: "Edit result" });
      expect(
        paragraph(
          `Waiting for Member to confirm. It confirms on its own on ${ENTRY_DEADLINE_TEXT} unless Member disputes it.`
        ).querySelectorAll("b")
      ).toHaveLength(2);
      expect(wrongLooks(waiting, [[["border-color", "border"], "var(--psl-gold)"]])).toEqual([]);
      await user.click(edit);
      expect(screen.getByText("Cancel asks before it drops your changes.")).toBeTruthy();
      const deck = screen.getByLabelText("Deck played (optional)") as HTMLSelectElement;
      await waitFor(() =>
        expect([...deck.options].map((option) => option.textContent)).toEqual(["No deck", "Boros Aggro (now Week One Tempo)"])
      );
      expect(wrongLooks(waiting, [[["border-color", "border"], "var(--border-color-strong)"]])).toEqual([]);
    });

    it("shows a waiting result in bold to a member who isn't playing (27)", async () => {
      const schedule = enteredSchedule() as { schedule: { matches: Array<Record<string, unknown>> } };
      schedule.schedule.matches[0].player_one = { id: "user-3", username: "rival", display_name: "Rival" };
      answerMatchPage({ result: withResult(matchResultEnvelope("pending")), schedule });

      renderAt(MATCH_PAGE);

      const waiting = await screen.findByText("Waiting for the other player to confirm");
      expect(inheritedValue(waiting, "font-weight")).toBe("600");
      expect(wrongLooks(waiting, [["font-size", "0.9375rem"]])).toEqual([]);
    });

    it("offers Try again as a text link at the end when the decks didn't load (28)", async () => {
      let deckReads = 0;
      answerMatchPage({
        onRequest: (_method, path) => {
          if (!path.startsWith("/seasons/season-1/decks/")) {
            return undefined;
          }
          deckReads += 1;
          return deckReads === 1 ? failedRead() : undefined;
        }
      });
      const user = userEvent.setup();

      renderAt(MATCH_PAGE);

      const failed = (await screen.findByText(/^We couldn't load your season decks\./)).closest(
        ".psl-match-inline"
      ) as HTMLElement;
      const retry = within(failed).getByRole("button", { name: "Try again" });
      expect(
        wrongLooks(retry, [
          ["margin-left", "auto"],
          ["font-size", "0.8125rem"],
          ["color", "var(--accent-gold-hover)"],
          ["border", "0"]
        ])
      ).toEqual([]);
      await user.click(retry);
      await waitFor(() => expect(screen.queryByText(/^We couldn't load your season decks\./)).toBeNull());
    });

    it("shows a final result's winner, steps, trail, time and decks in its sizes (29 to 38)", async () => {
      answerMatchPage({ result: finalResult() });

      renderAt(MATCH_PAGE);

      const trail = await screen.findByRole("list", { name: "How it was decided" });
      const band = await findBand();
      expect(
        wrongLooks(within(band).getByText("WINNER"), [
          ["font-size", "0.6875rem"],
          ["font-weight", "700"],
          ["letter-spacing", "0.06em"],
          ["color", "var(--interactive-text)"],
          ["padding", "0.0625rem 0.375rem"]
        ])
      ).toEqual([]);
      expect(
        wrongLooks(part(band, ".psl-match-player-name b"), [["font-size", "1.375rem"], ["line-height", undefined]])
      ).toEqual([]);

      // 33: the day each step was done; the entry names its player even to them.
      expect(stepTexts()).toEqual([
        "✓Agree a timeTimeSun, Jun 7, 4:00 PM",
        "✓PlayPlaySun, Jun 7",
        "✓Enter the resultResultMember entered it",
        "✓Planeswalker confirmedConfirmMon, Jun 8"
      ]);
      // 32: the done circles.
      expect(
        wrongLooks(part(screen.getByRole("list", { name: "Steps" }), ".is-done i"), [
          ["background", "var(--psl-step-done-bg)"],
          ["border-color", "var(--psl-step-done-border)"],
          ["color", "var(--psl-chip-green-text)"]
        ])
      ).toEqual([]);

      // 35: the trail; a result its player confirmed keeps its full times.
      expect(within(trail).getAllByRole("listitem").map((line) => line.textContent)).toEqual([
        "Member entered Planeswalker won 2–1Sun, Jun 7, 4:30 PM EDT",
        "GG.",
        "Planeswalker confirmed itMon, Jun 8, 9:02 AM EDT"
      ]);
      expect(wrongLooks(trail, [["padding", "0.25rem 1rem 0.875rem"]])).toEqual([]);
      const [entered, note, confirmed] = within(trail).getAllByRole("listitem");
      expect(
        wrongLooks(entered, [
          ["grid-template-columns", "1.375rem minmax(0, 1fr) auto"],
          ["font-size", "0.84375rem"],
          ["padding", "0.4375rem 0"]
        ])
      ).toEqual([]);
      expect(wrongLooks(part(entered, "small"), [["font-size", "0.78125rem"]])).toEqual([]);
      expect(
        wrongLooks(part(entered, ".psl-match-dot"), [["width", "0.625rem"], ["background", "var(--psl-gold)"]])
      ).toEqual([]);
      expect(wrongLooks(part(confirmed, ".psl-match-dot"), [["background", "var(--psl-dot-good)"]])).toEqual([]);
      expect(wrongLooks(note, [["font-style", "italic"], ["color", "var(--psl-text)"]])).toEqual([]);

      // 36: the Match time card's foot has no line of its own.
      const fixed = within(panel("Match time")).getByText("The time is fixed once a result is entered.");
      expect(
        wrongLooks(fixed, [["font-size", "0.78125rem"], ["padding", "0 0.875rem 0.625rem"], ["border-top", undefined]])
      ).toEqual([]);

      // 38: a deck is plain underlined text in its row.
      const decks = panel("Decks");
      const link = within(decks).getByRole("button", { name: "Boros Aggro" });
      expect(
        wrongLooks(link, [
          ["color", "var(--psl-text-muted)"],
          ["font-weight", "600"],
          [["min-block-size", "min-height"], "0"],
          ["text-decoration", "underline"]
        ])
      ).toEqual([]);
      expect(link.parentElement?.textContent).toBe("Boros Aggro (now Boros Rush)");
      expect(wrongLooks(part(decks, ".psl-match-panel-note"), [["font-size", "0.8125rem"]])).toEqual([]);
    });

    it.each([
      { source: "deadline_confirm", times: ["Sun, Jun 7, 4:30 PM", "Tue, Jun 9, 6:15 PM"] },
      { source: "submission_chosen", times: ["Sun, 4:30 PM", "Tue, 6:15 PM"] },
      { source: "corrected", times: ["Sun, 4:30 PM", "Tue, 6:15 PM"] }
    ])("shortens the trail's times of a $source result (39)", async ({ source, times }) => {
      answerMatchPage({
        result: withResult(matchResultEnvelope("confirmed", [resultSubmissionEnvelope(null)]), {
          resolution_source: source,
          resolved_at: "2026-06-09T22:15:00Z"
        })
      });

      renderAt(MATCH_PAGE);

      const trail = await screen.findByRole("list", { name: "How it was decided" });
      expect([...trail.querySelectorAll("small")].map((time) => time.textContent)).toEqual(times);
    });

    it("shows a dispute to a player with short times, its flag in the band and when it was played (39, 40, 42)", async () => {
      answerMatchPage({ result: disputedResult() });

      renderAt(MATCH_PAGE);

      expect(await screen.findByText("You entered · Sun, 4:30 PM")).toBeTruthy();
      const disputed = screen.getByText("Member disputed · Mon, 9:02 AM");
      expect(
        wrongLooks(disputed.closest(".psl-match-entry"), [
          ["border-color", "var(--danger-border)"],
          ["background", "color-mix(in srgb, var(--accent-red) 16%, transparent)"]
        ])
      ).toEqual([]);
      const band = await findBand();
      expect(within(band).getByText("Disputed").querySelector("svg.lucide-flag")?.getAttribute("width")).toBe("16");
      expect(within(band).getByText("Sun, Jun 7, 4:00 PM EDT").parentElement?.textContent).toBe(
        "Played Sun, Jun 7, 4:00 PM EDT"
      );
    });

    it("says a match was cancelled in bold (41)", async () => {
      answerMatchPage({ result: withResult(matchResultEnvelope("cancelled")) });

      renderAt(MATCH_PAGE);

      const text = await screen.findByText("This match was cancelled with no points awarded.");
      expect(wrongLooks(text, [["font-weight", "600"], ["font-size", "0.9375rem"]])).toEqual([]);
    });

    it("gives a commissioner the dispute, the agreed time and the panel's groups as it draws them (39, 43 to 47)", async () => {
      answerMatchPage({ result: disputedResult(), role: "commissioner" });

      renderAt(MATCH_PAGE);

      const commissioner = await screen.findByRole("region", { name: "Commissioner" });
      expect(await screen.findByText("You entered · Sun, Jun 7, 4:30 PM")).toBeTruthy();
      expect(screen.getByText("Member disputed · Mon, Jun 8, 9:02 AM")).toBeTruthy();
      // 43, 44: the left column ends with the agreed time and who set it.
      expect([...panel("Match time").querySelectorAll("dt")].map((term) => term.textContent)).toEqual(["Agreed time", "Set by"]);
      expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();
      expect(screen.queryByRole("region", { name: "How results work" })).toBeNull();

      // 45: the outcome beside its button; only names too long for the row wrap it.
      const resolve = within(commissioner).getByRole("button", { name: "Resolve with Planeswalker's entry" });
      expect(resolve.nextElementSibling?.textContent).toBe("Planeswalker won 2–0");
      expect(wrongLooks(resolve.parentElement, [["gap", "0.5rem"]])).toEqual([]);
      // 46: a line between the groups, and none above the first.
      const groups = [...commissioner.querySelectorAll(".psl-match-commissioner-group")];
      expect(groups.map((group) => part(group, ".psl-match-label").textContent)).toEqual([
        "SETTLE THE DISPUTE",
        "OR ENTER THE CORRECT RESULT",
        "FORFEIT"
      ]);
      expect(groups.map((group) => browserCascadedValue(group, "border-top"))).toEqual([
        undefined,
        "1px solid var(--border-color)",
        "1px solid var(--border-color)"
      ]);
      // The corrected score and its button share a row, the button at its end; with no room for both, it wraps to the left.
      const save = within(commissioner).getByRole("button", { name: "Save corrected result" });
      const correctionScore = within(commissioner).getByRole("group", { name: "Correction score" });
      expect(correctionScore.parentElement).toBe(save.parentElement);
      expect(wrongLooks(correctionScore, [["flex", "1 0 auto"]])).toEqual([]);
      expect(browserCascadedValue(save, "margin-left")).toBeUndefined();
      // 47: Record forfeit is plain; its confirm step still warns.
      const forfeit = within(commissioner).getByRole("button", { name: "Record forfeit" });
      expect(forfeit.className).toBe("button");
      expect(forfeit.querySelector("svg.lucide-ban")).not.toBeNull();
      expect(
        wrongLooks(part(commissioner, ".psl-match-danger-zone"), [
          ["margin", "0.5rem 1rem 1rem"],
          ["padding", "0.75rem 0.875rem"],
          ["border", "1px solid color-mix(in srgb, var(--psl-dot-bad) 55%, transparent)"],
          ["background", "color-mix(in srgb, var(--accent-red) 12%, transparent)"]
        ])
      ).toEqual([]);
      expect(
        wrongLooks(within(commissioner).getByText("Pick a winner and a score first."), [["color", "var(--psl-warning-text)"]])
      ).toEqual([]);
    });

    it("keeps a final result's deck links for a commissioner, who has no other place to open them (44)", async () => {
      answerMatchPage({ result: finalResult(), role: "commissioner" });

      renderAt(MATCH_PAGE);

      const decks = await screen.findByRole("region", { name: "Decks" });
      expect(await within(decks).findByRole("button", { name: "Boros Aggro" })).toBeTruthy();
      expect([...panel("Match time").querySelectorAll("dt")].map((term) => term.textContent)).toEqual(["Agreed time", "Set by"]);
    });

    it("draws a bye in its sizes (48)", async () => {
      answerMatchPage({ schedule: withWeekOneBye(buildScheduleEnvelope("published")) });

      renderAt("/seasons/season-1/matches/match-bye");

      const name = await screen.findByText("Draft Fan has a bye", { selector: "b" });
      expect(wrongLooks(name, [["font-size", "1.25rem"], ["letter-spacing", "0"]])).toEqual([]);
      expect(wrongLooks(name.nextElementSibling, [["font-size", "0.83333rem"]])).toEqual([]);
      expect(wrongLooks(name.parentElement, [["gap", "0"]])).toEqual([]);
      expect(wrongLooks(screen.getByText(/^No match, time or result this week\./), [["font-size", "0.875rem"]])).toEqual([]);
      expect(wrongLooks(screen.getByRole("link", { name: "Back to season" }), [["font-size", "0.8125rem"]])).toEqual([]);
    });

    it("names the round under an empty playoff slot, and in the Match time card (49)", async () => {
      answerMatchPage({ bracket: bracketWithFeeder("winner") });

      renderAt("/seasons/season-1/matches/match-5");

      const band = await findBand("Commissioner vs Winner of Commissioner vs Member");
      expect(within(band).getByText("Winner of Commissioner vs Member").nextElementSibling?.textContent).toBe("Semifinal 1");
      expect(within(panel("Match time")).getByText("Round").nextElementSibling?.textContent).toBe(
        "Championship · Sat, Sep 12 – Fri, Sep 18"
      );
    });

    it("loads with three gradient lines in no box, under the Season title (1, 51)", async () => {
      globalThis.fetch = vi.fn((input: RequestInfo | URL) =>
        String(input).endsWith("/auth/me") ? Promise.resolve(verifiedUserResponse()) : new Promise<Response>(() => undefined)
      ) as unknown as typeof fetch;

      renderAt(MATCH_PAGE);

      expect(await screen.findByText("Loading match…", { selector: "[role='status']" })).toBeTruthy();
      const shell = part(document.body, ".psl-match-shell");
      expect(shell.querySelector(".box")).toBeNull();
      const lines = [...shell.querySelectorAll(".psl-skeleton")];
      expect(lines.map((line) => browserCascadedValue(line, "width"))).toEqual(["60%", "85%", "40%"]);
      expect(wrongLooks(lines[0], [["height", "14px"], ["border-radius", "7px"]])).toEqual([]);
      expect(wrongLooks(lines[0].parentElement, [["gap", "0.875rem"], ["max-width", "42.8125rem"]])).toEqual([]);
      expect(document.querySelector(".psl-navbar-page-title")?.textContent).toBe("Season");
    });

    it("sizes the missing match's message and its way back (53)", async () => {
      answerMatchPage();

      renderAt("/seasons/season-1/matches/match-gone");

      const missing = (await screen.findByText(/^This match isn't in Friday Sealed's schedule\./)).parentElement as HTMLElement;
      expect(wrongLooks(missing, [["font-size", "0.84375rem"], ["padding", "0.625rem 0.75rem"], ["margin", "0"]])).toEqual([]);
      expect(wrongLooks(missing.parentElement, [["padding", "0.75rem 1.125rem 1rem"], ["gap", "0.875rem"]])).toEqual([]);
      expect(wrongLooks(screen.getByRole("link", { name: "Back to season" }), [["font-size", "0.8125rem"]])).toEqual([]);
    });

    it("puts a phone's match in one block before a result: the week, the time and the status (54 to 56, 58, 60, 62)", async () => {
      onPhone();
      answerMatchPage();

      renderAt(MATCH_PAGE);

      const band = await findBand();
      expect(await within(band).findByText("You · 1st")).toBeTruthy();
      expect(within(band).getByText("2nd")).toBeTruthy();
      expect(part(band, ".psl-match-crumb").textContent).toBe("‹ Back to season");
      const meta = part(band, ".psl-match-meta");
      await waitFor(() =>
        expect([...meta.children].map((item) => item.textContent)).toEqual([
          "Week 1 · Sun, Jun 7, 4:00 PM EDT",
          "Main table",
          "Waiting for a result"
        ])
      );
      expect(meta.querySelector("svg")).toBeNull();
      expect(part(band, ".psl-match-mid").textContent).toBe("VS");

      const looks = (selector: string, wanted: Look[]) => wrongLooks(part(document.body, selector), wanted, PHONE_VIEWPORT);
      expect(looks(".psl-match-shell", [["gap", "0.75rem"]])).toEqual([]);
      expect(looks(".psl-match-grid", [["gap", "0.75rem"]])).toEqual([]);
      expect(looks(".psl-match-column", [["gap", "0.75rem"]])).toEqual([]);
      expect(looks(".psl-match-band", [["padding", "0.75rem"], ["gap", "0.625rem"]])).toEqual([]);
      expect(looks(".psl-match-meta", [["font-size", "0.78125rem"], ["gap", "0.375rem 0.75rem"]])).toEqual([]);
      expect(looks(".psl-match-player-name small", [["font-size", "0.75rem"]])).toEqual([]);
      expect(looks(".psl-match-steps b", [["font-size", "0.71875rem"]])).toEqual([]);
      expect(looks(".psl-match-steps li", [["padding", "0.5rem 0.25rem"], ["gap", "0.25rem"]])).toEqual([]);

      const time = panel("Match time");
      expect([...time.querySelectorAll("dl > div")].map((row) => row.textContent)).toEqual([
        "Set byMember",
        "Week endsFri, Jun 12, 11:59 PM"
      ]);
      expect(within(time).getByRole("button", { name: "Change time" })).toBeTruthy();
      // The task comes first: its help texts stay for screen readers.
      const enter = panel("Enter the result");
      expect(shownText(enter, PHONE_VIEWPORT)).not.toContain("Your Friday Sealed decks.");
      expect(enter.textContent).toContain("Your Friday Sealed decks.");
    });

    it("keeps a phone's Match time rows when there is nothing shorter to show (60)", async () => {
      onPhone();
      const bracket = playoffBracketEnvelope() as { playoff_bracket: { matches: Array<Record<string, unknown>> } };
      bracket.playoff_bracket.matches[0].player_two_user_id = null;
      answerMatchPage({
        bracket,
        onRequest: (_method, path) => {
          if (path !== "/seasons/season-1") {
            return undefined;
          }
          const season = seasonEnvelope("member", "scheduled") as { season: Record<string, unknown> };
          season.season.playoff_start_date = null;
          return jsonResponse(season);
        }
      });

      renderAt("/seasons/season-1/matches/match-5");

      const time = await screen.findByRole("region", { name: "Match time" });
      expect(within(time).getByText("Agreed time").nextElementSibling?.textContent).toBe("Set once both players are known");
    });

    it("shows a phone a final result with no steps or Match time, and a short trail (55, 57, 59 to 61)", async () => {
      onPhone();
      answerMatchPage({ result: finalResult() });

      renderAt(MATCH_PAGE);

      const trail = await screen.findByRole("list", { name: "How it was decided" });
      const band = await findBand();
      expect(part(band, ".psl-match-meta").firstElementChild?.textContent).toBe("Week 1 · played Sun, Jun 7");
      expect(part(band, ".psl-match-mid").textContent).toBe("2–1Final");
      expect(within(trail).getAllByRole("listitem").map((line) => line.textContent)).toEqual([
        "Member entered 2–1Sun 4:30 PM",
        "GG.",
        "Planeswalker confirmedMon 9:02 AM"
      ]);
      expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
      expect(screen.queryByRole("region", { name: "Match time" })).toBeNull();
      expect(shownText(part(resultPanel(), ".psl-match-panel-head"), PHONE_VIEWPORT)).toBe("How it was decided");
      const decks = panel("Decks");
      expect(within(decks).queryByText("Open in the deck viewer")).toBeNull();
      expect(within(decks).getByRole("button", { name: "Boros Aggro" })).toBeTruthy();
    });

    it("keeps the winner in a phone's trail when the result ended differently from the entry (59)", async () => {
      onPhone();
      answerMatchPage({
        result: withResult(
          matchResultEnvelope("confirmed", [
            resultSubmissionEnvelope(null),
            memberEntry({ kind: "dispute", player_one_game_wins: null, player_two_game_wins: null, winner_user_id: null })
          ]),
          {
            player_one_game_wins: 1,
            player_two_game_wins: 2,
            resolution_source: "corrected",
            resolved_at: "2026-06-09T22:15:00Z",
            winner_user_id: "user-2"
          }
        )
      });

      renderAt(MATCH_PAGE);

      const trail = await screen.findByRole("list", { name: "How it was decided" });
      expect(within(trail).getAllByRole("listitem").map((line) => line.textContent)).toEqual([
        "Planeswalker entered Planeswalker won 2–0Sun 4:30 PM",
        "Member disputedSun 4:30 PM",
        "GG.",
        "A commissioner settled it: Member won 2–1Tue 6:15 PM"
      ]);
    });

    it("asks a phone for the answer in fewer words, without naming who entered it twice (frame 9)", async () => {
      onPhone();
      answerMatchPage({ result: withResult(matchResultEnvelope("pending", [memberEntry()])) });

      renderAt(MATCH_PAGE);

      const answer = await screen.findByRole("region", { name: "Member entered the result" });
      expect(part(answer, ".psl-match-entry").textContent).toBe("Planeswalker won 2–0GG.");
      expect(
        paragraph(`Confirm it, or dispute it and a commissioner decides. It confirms on its own on ${ENTRY_DEADLINE_TEXT}.`)
      ).toBeTruthy();
      expect(
        wrongLooks(screen.getByRole("button", { name: "Confirm result" }), [["flex", "1"]], PHONE_VIEWPORT)
      ).toEqual([]);
    });

    it.each([
      { layout: "", names: ["Planeswalk", "Data Soong"] },
      { layout: " is-tight", names: ["Elgalloloco", "Data"] },
      { layout: " is-stacked", names: ["Data", "Captainplaneswalker1"] }
    ])("never breaks $names in the middle of a word on a phone (63)", async ({ layout, names }) => {
      onPhone();
      answerMatchPage({ schedule: buildScheduleEnvelope("published", names[0], names[1]) });

      renderAt(MATCH_PAGE);

      const band = await findBand(`${names[0]} vs ${names[1]}`);
      const faceoff = part(band, ".psl-match-faceoff");
      expect(faceoff.className).toBe(`psl-match-faceoff${layout}`);
      const size = layout === " is-tight" ? "0.8125rem" : "1rem";
      const columns = layout === " is-stacked" ? "minmax(0, 1fr)" : "minmax(0, 1fr) auto minmax(0, 1fr)";
      expect(wrongLooks(part(faceoff, "b"), [["font-size", size]], PHONE_VIEWPORT)).toEqual([]);
      expect(wrongLooks(faceoff, [["grid-template-columns", columns]], PHONE_VIEWPORT)).toEqual([]);
      // Wider screens have the room.
      expect(wrongLooks(part(faceoff, "b"), [["font-size", "1.375rem"]])).toEqual([]);
      expect(wrongLooks(faceoff, [["grid-template-columns", "minmax(0, 1fr) auto minmax(0, 1fr)"]])).toEqual([]);
    });
  });

  // The picker mockup's match: Data (Central) and Troi (Eastern) in Week 3, Sun, Dec 13 – Sat, Dec 19, 2026, seen on
  // Mon, Dec 14 at noon in Chicago.
  describe("the match time picker (#795)", () => {
    const CHIPS = ["Just the day", "6:00 PM 7 ET", "7:00 PM 8 ET", "8:00 PM 9 ET", "9:00 PM 10 ET", "Other time…"];
    const TUE_8PM_CENTRAL = "2026-12-16T02:00:00Z";
    const NOT_TOLD = "Your time. The players' time zones aren't shown to other members.";
    const MATCH_PAGE = "/seasons/season-1/matches/match-1";

    interface PickerPage {
      agreedAt?: string | null;
      agreedOn?: string | null;
      inCatchUp?: boolean;
      now?: string;
      onRequest?: MatchPageAnswers["onRequest"];
      result?: Record<string, unknown>;
      role?: MatchPageAnswers["role"];
      roles?: string[];
      roundStart?: string | null;
      setBy?: string;
      // The viewer: Data, Troi, or someone who isn't playing.
      viewer?: "data" | "other" | "troi";
      viewerZone?: string;
      // As the server sends them to this viewer.
      zones?: [string | null, string | null];
    }

    function match(agreedAt: string | null, agreedOn: string | null, setBy: string, viewer = "data") {
      const [data, troi] = viewer === "data" ? ["user-1", "user-2"] : viewer === "troi" ? ["user-9", "user-1"] : ["user-8", "user-9"];
      return {
        id: "match-1",
        round_number: 1,
        round_label: "Week 3",
        round_start_date: "2026-12-13",
        status: "scheduled",
        is_bye: false,
        is_main_table: false,
        player_one: { id: data, username: "data", display_name: "Data" },
        player_two: { id: troi, username: "troi", display_name: "Troi" },
        bye_player: null,
        agreed_match_time_at: agreedAt,
        agreed_match_date:
          agreedOn ??
          (agreedAt && new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(agreedAt))),
        agreed_match_time_set_by_user_id: agreedAt || agreedOn ? setBy : null,
        result_summary: null
      };
    }

    function openMatch({
      agreedAt = null,
      agreedOn = null,
      inCatchUp = false,
      now = "2026-12-14T18:00:00Z",
      onRequest,
      result = { result: null, locked_reason: null },
      role = "member",
      roles = ["user"],
      roundStart = "2026-12-13",
      setBy = "user-1",
      viewer = "data",
      viewerZone = "America/Chicago",
      zones = ["America/Chicago", "America/New_York"]
    }: PickerPage = {}) {
      vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
      const shownMatch = { ...match(agreedAt, agreedOn, setBy, viewer), round_start_date: roundStart };
      const schedule = buildScheduleEnvelope("published") as {
        schedule: { matches: unknown[]; rounds: Array<Record<string, unknown>> };
      };
      schedule.schedule.rounds[0] = { ...schedule.schedule.rounds[0], label: "Week 3", round_start_date: roundStart };
      schedule.schedule.matches = [shownMatch];
      const fetchMock = answerMatchPage({
        onRequest: (method, path, body) => {
          const answer = onRequest?.(method, path, body);
          if (answer) {
            return answer;
          }
          if (path === "/auth/me") {
            return verifiedUserResponse(roles, viewerZone, role === "commissioner" ? ["matches.write"] : []);
          }
          if (path === "/seasons/season-1" && inCatchUp) {
            const season = seasonEnvelope(role, "scheduled") as { season: Record<string, unknown> };
            return jsonResponse({ season: { ...season.season, catch_up: true, in_catch_up: true } });
          }
          if (method === "GET" && path.endsWith("/result")) {
            return jsonResponse({
              ...result,
              player_one: { id: shownMatch.player_one.id, time_zone: zones[0] },
              player_two: { id: shownMatch.player_two.id, time_zone: zones[1] }
            });
          }
          if (method === "PUT") {
            return jsonResponse({
              match: match(
                (body?.agreed_match_time_at as string | null | undefined) ?? null,
                (body?.agreed_match_date as string | null | undefined) ?? null,
                "user-1",
                viewer
              )
            });
          }
          return undefined;
        },
        role,
        schedule
      });
      renderAt(MATCH_PAGE);
      return fetchMock;
    }

    function region(name: string): Promise<HTMLElement> {
      return screen.findByRole("region", { name });
    }

    const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s/g, " ");
    const lines = (element: Element) => [...element.children].map(text);
    const summary = () => lines(part(document.body, ".psl-match-summary .psl-match-when"));
    const saveButton = () => screen.getByRole("button", { name: "Save agreed time" }) as HTMLButtonElement;
    const names = (group: string) =>
      within(screen.getByRole("radiogroup", { name: group }))
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-label") ?? text(radio.closest("label")));
    const time = (name: string) => screen.getByRole("radio", { name: (shownName) => shownName.replace(/\s/g, " ") === name });
    const timeRegions = () => screen.getAllByRole("region", { name: "Match time" });

    it("picks a day and a time in two taps, and says what gets saved in both zones (frame 1)", async () => {
      const fetchMock = openMatch();
      const user = userEvent.setup();

      const agree = await region("Agree a time with Troi");
      expect(text(part(agree, ".psl-match-lead"))).toBe(
        "Result entry opens at the time you agree, so set it first. Pick a day in Week 3, then a time or Just the day."
      );
      await waitFor(() => expect(names("Time")).toEqual(CHIPS));
      expect(names("Day")).toEqual([
        "Sunday, December 13",
        "Monday, December 14",
        "Tuesday, December 15",
        "Wednesday, December 16",
        "Thursday, December 17",
        "Friday, December 18",
        "Saturday, December 19"
      ]);
      const days = within(screen.getByRole("radiogroup", { name: "Day" })).getAllByRole("radio");
      expect(days.map((day) => text(day.closest("label")))).toEqual([
        "Sun13Dec",
        "TODAYMon14Dec",
        "Tue15Dec",
        "Wed16Dec",
        "Thu17Dec",
        "Fri18Dec",
        "Sat19Dec"
      ]);
      expect(days.map((day) => day.getAttribute("aria-current"))).toEqual([null, "date", null, null, null, null, null]);
      expect(days.map((day) => day.closest("label")?.classList.contains("is-past"))).toEqual([
        true,
        false,
        false,
        false,
        false,
        false,
        false
      ]);
      expect([...agree.querySelectorAll(".psl-match-pick-label")].map(text)).toEqual(["DayWeek 3", "Timeyour time, CST"]);
      // The old fields are gone.
      expect(document.querySelector("input[type=date], input[type=time]")).toBeNull();
      expect(screen.queryByText(/New York week/)).toBeNull();

      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("8:00 PM 9 ET"));

      expect(summary()).toEqual([
        "Tue, Dec 15 at 8:00 PM CST",
        "That's 9:00 PM for Troi (EST)",
        "Result entry opens then"
      ]);
      expect(saveButton().disabled).toBe(false);
      expect(within(await region("Result")).getByText(/^Set a match time above first\. Once the match starts/)).toBeTruthy();
      const zone = within(timeRegions()[0]).getByText("Troi's time zone");
      expect(zone.nextElementSibling?.textContent).toBe("Eastern (EST)");

      await user.click(saveButton());
      const step = await findStepDialog("Save agreed time");
      expect(
        within(step).getByText(
          (_, element) =>
            element?.tagName === "P" &&
            text(element) ===
              "Save the agreed time: Tue, Dec 15, 8:00 PM CST (9:00 PM for Troi)? Troi gets a notification."
        )
      ).toBeTruthy();
      await confirmStep(user, "Save agreed time");
      expect(text(await screen.findByText(/^Agreed time saved/))).toBe(
        "Agreed time saved: Tue, Dec 15, 8:00 PM CST (9:00 PM for Troi). Troi was notified."
      );
      expect(sentRequests(fetchMock, "PUT")).toEqual([
        [
          "/api/v1/seasons/season-1/schedule/matches/match-1/agreed-time",
          { agreed_match_time_at: "2026-12-16T02:00:00.000Z" }
        ]
      ]);
      // Frame 3: the agreed card takes the picker's place, alone.
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(timeRegions()).toHaveLength(1);
      expect(lines(part(timeRegions()[0], ".psl-match-when"))).toEqual([
        "Tue, Dec 15 at 8:00 PM CST",
        "That's 9:00 PM for Troi (EST)",
        "Set by you · Result entry opens then"
      ]);
    });

    it("keeps Save off until a day is picked, and saves Just the day as a New York day (frame 2)", async () => {
      const fetchMock = openMatch();
      const user = userEvent.setup();
      await region("Agree a time with Troi");

      expect(summary()).toEqual(["Pick a day", "Then a time, or Just the day"]);
      expect(saveButton().disabled).toBe(true);
      expect(screen.queryAllByRole("radio", { checked: true })).toEqual([]);
      // A time first still waits for its day, and doesn't count as unsaved work to lose without one.
      await user.click(time("Just the day"));
      expect(summary()[0]).toBe("Pick a day");
      expect(saveButton().disabled).toBe(true);

      await user.click(dayButton("Wednesday, December 16"));
      expect(time("Just the day")).toHaveProperty("checked", true);
      expect(summary()).toEqual([
        "Wed, Dec 16, any time",
        "Result entry opens at the start of the day, New York time (11:00 PM Tue for you)"
      ]);
      await user.click(saveButton());
      const step = await findStepDialog("Save agreed time");
      expect(
        within(step).getByText(
          (_, element) =>
            element?.tagName === "P" &&
            text(element) ===
              "Save the agreed day: Wed, Dec 16, any time? Result entry opens at the start of the day, New York time. Troi gets a notification."
        )
      ).toBeTruthy();
      await confirmStep(user, "Save agreed time");
      expect(await screen.findByText("Agreed time saved: Wed, Dec 16, any time. Troi was notified.")).toBeTruthy();
      expect(sentRequests(fetchMock, "PUT")[0][1]).toEqual({
        agreed_match_date: "2026-12-16",
        agreed_match_time_at: null
      });
      expect(lines(part(timeRegions()[0], ".psl-match-when"))).toEqual([
        "Wed, Dec 16, any time",
        "Set by you · Result entry opens at the start of the day, New York time (11:00 PM Tue for you)"
      ]);
    });

    it("picks Just the day with a day tapped first, and says when entry opens right away", async () => {
      openMatch();
      const user = userEvent.setup();
      await region("Agree a time with Troi");

      await user.click(dayButton("Sunday, December 13"));

      expect(time("Just the day")).toHaveProperty("checked", true);
      expect(summary()).toEqual(["Sun, Dec 13, any time", "Result entry opens right away"]);
      expect(saveButton().disabled).toBe(false);
    });

    it("takes any other time in its field, and refuses one after the week ends (frame 2)", async () => {
      openMatch();
      const user = userEvent.setup();
      await region("Agree a time with Troi");
      await waitFor(() => expect(names("Time")).toEqual(CHIPS));

      await user.click(dayButton("Saturday, December 19"));
      await user.click(time("Other time…"));
      const field = screen.getByLabelText("Other time") as HTMLInputElement;
      expect(document.activeElement).toBe(field);
      expect([field.type, field.step]).toEqual(["time", "900"]);
      expect(summary()).toEqual(["Sat, Dec 19", "Enter the time, or pick Just the day"]);
      expect(saveButton().disabled).toBe(true);

      fireEvent.change(field, { target: { value: "14:30" } });
      expect(text(field.nextElementSibling)).toBe("That's 3:30 PM for Troi");
      expect(summary()).toEqual([
        "Sat, Dec 19 at 2:30 PM CST",
        "That's 3:30 PM for Troi (EST)",
        "Result entry opens then"
      ]);
      // A typed time that is also a button's stays in the field.
      fireEvent.change(field, { target: { value: "20:00" } });
      expect(field.isConnected).toBe(true);
      expect(time("Other time…")).toHaveProperty("checked", true);

      fireEvent.change(field, { target: { value: "23:30" } });
      const error = screen.getByRole("alert");
      expect(text(error)).toBe("The week ends Sat, Dec 19 at 10:59 PM CST. Pick an earlier time.");
      expect(field.getAttribute("aria-invalid")).toBe("true");
      expect(field.getAttribute("aria-describedby")).toContain(error.id);
      expect(field.nextElementSibling).toBeNull();
      expect(summary()).toEqual(["Sat, Dec 19 at 11:30 PM CST", "After the week ends"]);
      expect(saveButton().disabled).toBe(true);
      fireEvent.submit(field.closest("form") as HTMLFormElement);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("moves through the days and the times with the arrow keys, and into the field from Other time…", async () => {
      // user-event finds a radio's group with CSS.escape, which jsdom lacks.
      vi.stubGlobal("CSS", { escape: (value: string) => value.replace(/[^\w-]/g, "\\$&") });
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      openMatch();
      const user = userEvent.setup();
      await region("Agree a time with Troi");
      await waitFor(() => expect(names("Time")).toEqual(CHIPS));

      await user.click(dayButton("Tuesday, December 15"));
      await user.keyboard("{ArrowRight}");
      expect(dayButton("Wednesday, December 16").checked).toBe(true);
      expect(document.activeElement).toBe(dayButton("Wednesday, December 16"));
      await user.click(time("8:00 PM 9 ET"));
      await user.keyboard("{ArrowRight}");
      expect(time("9:00 PM 10 ET")).toHaveProperty("checked", true);
      await user.keyboard("{ArrowRight}");
      const field = screen.getByLabelText("Other time") as HTMLInputElement;
      expect(document.activeElement).toBe(field);
      // The field starts from the time picked before it.
      expect(field.value).toBe("21:00");
    });

    it("reopens the picker with the saved choice, and Cancel puts the card back (frame 3)", async () => {
      openMatch({ agreedAt: TUE_8PM_CENTRAL });
      const user = userEvent.setup();

      const change = await screen.findByRole("button", { name: "Change time" });
      await user.click(change);

      expect(screen.getByRole("region", { name: "Agree a time with Troi" })).toBeTruthy();
      expect(document.activeElement).toBe(dayButton("Tuesday, December 15"));
      expect(screen.getAllByRole("radio", { checked: true })).toEqual([
        dayButton("Tuesday, December 15"),
        time("8:00 PM 9 ET")
      ]);
      // Before the match starts the card itself clears the time, so the picker only adds Cancel.
      expect(shownButtonsIn(".psl-match-summary")).toEqual(["Save agreed time", "Cancel"]);
      // Beside the picker, the Match time panel shows what is agreed now.
      expect(within(timeRegions()[0]).getByText("Week ends")).toBeTruthy();

      await user.click(time("6:00 PM 7 ET"));
      expect(currentUnsavedChanges()).not.toBeNull();
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(currentUnsavedChanges()).toBeNull();
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change time" }));
      expect(text(part(timeRegions()[0], ".psl-match-when b"))).toBe("Tue, Dec 15 at 8:00 PM CST");
    });

    function shownButtonsIn(selector: string): Array<string | undefined> {
      return within(part(document.body, selector)).getAllByRole("button").map(text);
    }

    it("clears the time from the agreed card, after today's confirm (frame 3)", async () => {
      const fetchMock = openMatch({ agreedAt: TUE_8PM_CENTRAL });
      const user = userEvent.setup();

      const clear = await screen.findByRole("button", { name: "Clear time" });
      await waitFor(() => expect(clear).toHaveProperty("disabled", false));
      await user.click(clear);
      const step = await findStepDialog("Clear time");
      expect(within(step).getByText("Clear the agreed time? Result entry stays closed until a new one is set.")).toBeTruthy();
      expect(sentRequests(fetchMock, "PUT")).toEqual([]);
      await confirmStep(user, "Clear time");

      expect(await screen.findByText("Agreed time cleared.")).toBeTruthy();
      expect(sentRequests(fetchMock, "PUT")[0][1]).toEqual({ agreed_match_time_at: null });
      expect(summary()).toEqual(["Pick a day", "Then a time, or Just the day"]);
    });

    it.each([
      {
        viewer: "the opponent",
        page: { setBy: "user-9", viewer: "troi", viewerZone: "America/New_York" },
        card: ["Tue, Dec 15 at 9:00 PM EST", "That's 8:00 PM for Data (CST)", "Set by Data · Result entry opens then"]
      },
      {
        viewer: "a player whose opponent has the same zone",
        page: { zones: ["America/Chicago", "America/Chicago"] },
        card: ["Tue, Dec 15 at 8:00 PM CST", "Same time zone as Troi · Set by you"]
      },
      {
        viewer: "a player whose opponent saved no zone",
        page: { zones: ["America/Chicago", null] },
        card: ["Tue, Dec 15 at 8:00 PM CST", "Troi hasn't set a time zone · Set by you"]
      },
      {
        viewer: "a player whose opponent's zone this browser doesn't know",
        page: { zones: ["America/Chicago", "Mars/Olympus"] },
        card: ["Tue, Dec 15 at 8:00 PM CST", "Set by you · Result entry opens then"]
      }
    ] as Array<{ card: string[]; page: PickerPage; viewer: string }>)(
      "shows $viewer the agreed time in their own zone first (frame 3)",
      async ({ card, page }) => {
        openMatch({ agreedAt: TUE_8PM_CENTRAL, ...page });

        const panel = await region("Match time");
        await waitFor(() => expect(lines(part(panel, ".psl-match-when"))).toEqual(card));
        expect(within(panel).getByText("Agreed").className).toContain("is-done");
        expect(shownButtonsIn(".psl-match-agreed")).toEqual(["Change time", "Clear time"]);
        // The card sits first in the left column, and the week's dates stay in the band.
        expect(document.querySelector(".psl-match-column")?.firstElementChild).toBe(panel);
        expect(timeRegions()).toEqual([panel]);
        expect(text(part(document.body, ".psl-match-band .psl-match-meta"))).toContain("Sun, Dec 13 – Sat, Dec 19");
      }
    );

    it("guesses no zone while the result loads or when the opponent saved none", async () => {
      openMatch({ zones: ["America/Chicago", null] });
      const user = userEvent.setup();
      await region("Agree a time with Troi");
      await waitFor(() => expect(matchChip()).toBe("Time not set"));

      expect(names("Time")).toEqual(["Just the day", "6:00 PM", "7:00 PM", "8:00 PM", "9:00 PM", "Other time…"]);
      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("8:00 PM"));
      expect(summary()).toEqual(["Tue, Dec 15 at 8:00 PM CST", "Result entry opens then"]);
      expect(screen.queryByText("Troi's time zone")).toBeNull();
      await user.click(saveButton());
      expect(text(await findStepDialog("Save agreed time"))).toContain(
        "Save the agreed time: Tue, Dec 15, 8:00 PM CST? Troi gets a notification."
      );
    });

    it("names the opponent's day or half of the day when it isn't the viewer's", async () => {
      openMatch({ zones: ["America/Chicago", "Asia/Tokyo"] });
      const user = userEvent.setup();
      await region("Agree a time with Troi");
      await waitFor(() => expect(names("Time")[3]).toBe("8:00 PM 11 AM GMT+9"));

      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("8:00 PM 11 AM GMT+9"));
      expect(summary()[1]).toBe("That's 11:00 AM Wed for Troi (GMT+9)");
    });

    it("gives a player Clear time in the reopened picker once the match has started (frame 2 of the Match mockup)", async () => {
      openMatch({ agreedAt: "2026-12-14T02:00:00Z", setBy: "user-2" });
      const user = userEvent.setup();

      const panel = await region("Match time");
      expect(await within(panel).findByText("Troi's time zone")).toBeTruthy();
      expect([...panel.querySelectorAll("dt")].map(text)).toEqual([
        "Agreed time",
        "Set by",
        "Week 3",
        "Week ends",
        "Troi's time zone"
      ]);
      expect(screen.queryByRole("button", { name: "Clear time" })).toBeNull();
      await user.click(within(panel).getByRole("button", { name: "Change time" }));
      expect(shownButtonsIn(".psl-match-summary")).toEqual(["Save agreed time", "Cancel", "Clear time"]);
      await user.click(screen.getByRole("button", { name: "Clear time" }));
      expect(await findStepDialog("Clear time")).toBeTruthy();
    });

    it("keeps the opponent's zone when a result write answers without it (AID-728)", async () => {
      openMatch({
        agreedAt: "2026-12-14T02:00:00Z",
        onRequest: (method) =>
          method === "POST"
            ? jsonResponse(matchResultEnvelope("pending", [resultSubmissionEnvelope()]))
            : method === "DELETE"
              ? jsonResponse(matchResultEnvelope("pending"))
              : undefined
      });
      const user = userEvent.setup();
      expect(await screen.findByText("Troi's time zone")).toBeTruthy();

      await user.click(await screen.findByRole("radio", { name: /^Data/ }));
      await user.click(screen.getByRole("radio", { name: "2–0" }));
      await user.click(screen.getByRole("button", { name: "Submit result" }));
      await confirmStep(user, "Submit result");
      expect(await screen.findByText("The time is fixed once a result is entered.")).toBeTruthy();
      await user.click(await screen.findByRole("button", { name: "Withdraw" }));
      await confirmStep(user, "Withdraw result");

      expect(await screen.findByText("Result withdrawn.")).toBeTruthy();
      expect(screen.getByText("Troi's time zone").nextElementSibling?.textContent).toBe("Eastern (EST)");
    });

    it("lets an admin who isn't playing set, change and clear the time in the Match time panel (frame 6)", async () => {
      const fetchMock = openMatch({ role: null, roles: ["admin"], viewer: "other", viewerZone: "America/Denver" });
      const user = userEvent.setup();

      const panel = await region("Match time");
      await waitFor(() =>
        expect(lines(part(panel, ".psl-match-when"))).toEqual(["Not set", "Data: Central (CST) · Troi: Eastern (EST)"])
      );
      expect(within(part(panel, ".psl-match-panel-head")).getByText("Not set").className).toContain("is-wait");
      expect(shownButtonsIn(".psl-match-agreed")).toEqual(["Set the time"]);
      // The Commissioner panel no longer has its own copy.
      expect(within(await region("Commissioner")).queryByText("MATCH TIME")).toBeNull();

      await user.click(within(panel).getByRole("button", { name: "Set the time" }));
      expect(timeRegions()).toEqual([panel]);
      // Two players, so the buttons name neither one's hour.
      expect(names("Time")).toEqual(["Just the day", "6:00 PM", "7:00 PM", "8:00 PM", "9:00 PM", "Other time…"]);
      expect(within(panel).getByText("Admins can set the time for both players; both get a notification.")).toBeTruthy();
      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("7:00 PM"));
      expect(summary()).toEqual([
        "Tue, Dec 15 at 7:00 PM MST",
        "That's 8:00 PM for Data (CST) · 9:00 PM for Troi (EST)",
        "Result entry opens then"
      ]);
      await user.click(saveButton());
      expect(text(await findStepDialog("Save agreed time"))).toContain(
        "Save the agreed time: Tue, Dec 15, 7:00 PM MST (8:00 PM for Data, 9:00 PM for Troi)? Both players get a notification."
      );
      await confirmStep(user, "Save agreed time");
      expect(text(await screen.findByText(/^Agreed time saved/))).toBe(
        "Agreed time saved: Tue, Dec 15, 7:00 PM MST (8:00 PM for Data, 9:00 PM for Troi). Both players were notified."
      );
      expect(sentRequests(fetchMock, "PUT")).toHaveLength(1);
      expect(shownButtonsIn(".psl-match-agreed")).toEqual(["Change time", "Clear time"]);
    });

    it("shows a commissioner who isn't playing both zones, and no way to set the time, as today (frame 6)", async () => {
      openMatch({
        agreedAt: TUE_8PM_CENTRAL,
        role: "commissioner",
        setBy: "user-7",
        viewer: "other",
        viewerZone: "America/New_York"
      });

      const panel = await region("Match time");
      await waitFor(() =>
        expect(lines(part(panel, ".psl-match-when"))).toEqual([
          "Tue, Dec 15 at 9:00 PM EST",
          "Data: Central (CST) · Troi: Eastern (EST)",
          "Set by an admin · Result entry opens then"
        ])
      );
      expect(within(panel).queryByRole("button")).toBeNull();
    });

    it("shows another member the agreed time in their own zone only (frame 6)", async () => {
      openMatch({ agreedAt: TUE_8PM_CENTRAL, viewer: "other", viewerZone: "America/Denver", zones: [null, null] });

      const panel = await region("Match time");
      await waitFor(() => expect(matchChip()).toBe("Waiting for a result"));
      expect(lines(part(panel, ".psl-match-when"))).toEqual(["Tue, Dec 15 at 7:00 PM MST", NOT_TOLD]);
      expect(within(panel).queryByRole("button")).toBeNull();
      expect(document.body.textContent).not.toMatch(/Eastern|Central|hasn't set a time zone/);
    });

    it("keeps who set the time on another member's phone, where the band has no room for it", async () => {
      onPhone();
      openMatch({ agreedAt: TUE_8PM_CENTRAL, setBy: "user-9", viewer: "other", viewerZone: "America/Denver", zones: [null, null] });

      const panel = await region("Match time");
      expect(lines(part(panel, ".psl-match-when"))).toEqual(["Tue, Dec 15 at 7:00 PM MST", NOT_TOLD, "Set by Troi"]);
      expect(text(within(panel).getByText("Week ends").nextElementSibling)).toBe("Sat, Dec 19, 9:59 PM");
    });

    it("takes a typed day for a round with no dates, as it has no week to offer", async () => {
      const fetchMock = openMatch({ roundStart: null });
      const user = userEvent.setup();
      await region("Agree a time with Troi");

      expect(screen.queryByRole("radiogroup", { name: "Day" })).toBeNull();
      fireEvent.change(screen.getByLabelText("Day"), { target: { value: "2026-12-16" } });
      expect(summary()[0]).toBe("Wed, Dec 16, any time");
      await user.click(saveButton());
      await confirmStep(user, "Save agreed time");
      await waitFor(() =>
        expect(sentRequests(fetchMock, "PUT")[0][1]).toEqual({ agreed_match_date: "2026-12-16", agreed_match_time_at: null })
      );
    });

    it("takes an hour of the week that falls on the day before it here, under Other time…", async () => {
      const fetchMock = openMatch();
      const user = userEvent.setup();
      await region("Agree a time with Troi");
      await waitFor(() => expect(names("Time")).toEqual(CHIPS));
      expect(names("Day")).toHaveLength(7);

      await user.click(time("Other time…"));
      expect(names("Day")[0]).toBe("Saturday, December 12");
      await user.click(dayButton("Saturday, December 12"));
      fireEvent.change(screen.getByLabelText("Other time"), { target: { value: "22:30" } });
      expect(saveButton().disabled).toBe(true);
      fireEvent.change(screen.getByLabelText("Other time"), { target: { value: "23:30" } });
      expect(summary()[0]).toBe("Sat, Dec 12 at 11:30 PM CST");
      await user.click(saveButton());
      await confirmStep(user, "Save agreed time");
      await waitFor(() => expect(sentRequests(fetchMock, "PUT")[0][1]).toEqual({ agreed_match_time_at: "2026-12-13T05:30:00.000Z" }));
    });

    it("shows a day whose midnight the clocks skip", async () => {
      openMatch({ now: "2026-09-04T18:00:00Z", roundStart: "2026-09-06", viewerZone: "America/Santiago" });
      const user = userEvent.setup();
      await region("Agree a time with Troi");

      await user.click(dayButton("Sunday, September 6"));
      expect(summary()[0]).toBe("Sun, Sep 6, any time");
      expect(screen.getByText("your time, GMT-3")).toBeTruthy();
      await user.click(time("Other time…"));
      fireEvent.change(screen.getByLabelText("Other time"), { target: { value: "00:30" } });
      expect(text(screen.getByRole("alert"))).toBe(
        "12:30 AM doesn't exist on Sun, Sep 6 in GMT-3 because the clocks change. Pick another time."
      );
      fireEvent.change(screen.getByLabelText("Other time"), { target: { value: "01:30" } });
      expect(screen.queryByRole("alert")).toBeNull();
      expect(saveButton().disabled).toBe(false);
    });

    it("keeps the week's end on the phone of a commissioner who plays the match", async () => {
      onPhone();
      openMatch({ agreedAt: "2026-12-14T02:00:00Z", role: "commissioner", setBy: "user-2" });

      const panel = await region("Match time");
      expect(text(within(panel).getByText("Week ends").nextElementSibling)).toBe("Sat, Dec 19, 10:59 PM");
    });

    it("keeps a playoff round's end on the phone of a commissioner who plays the match", async () => {
      onPhone();
      const bracket = playoffBracketEnvelope() as { playoff_bracket: { matches: Array<Record<string, unknown>> } };
      bracket.playoff_bracket.matches[0].agreed_match_time_at = "2026-06-07T20:00:00Z";
      answerMatchPage({ bracket, role: "commissioner" });

      renderAt("/seasons/season-1/matches/match-5");

      const panel = await region("Match time");
      expect(within(panel).getByText("Round ends")).toBeTruthy();
    });

    it("promises an admin's players no notification while the season catches up", async () => {
      openMatch({ inCatchUp: true, role: null, roles: ["admin"], viewer: "other" });
      const user = userEvent.setup();
      const panel = await region("Match time");
      await user.click(await within(panel).findByRole("button", { name: "Set the time" }));

      expect(within(panel).getByText("Admins can set the time for both players.")).toBeTruthy();
      expect(panel.textContent).not.toContain("notification");
    });

    it("moves focus to the Other time field, not to the day it adds before the week", async () => {
      openMatch({ role: null, roles: ["admin"], viewer: "other" });
      const user = userEvent.setup();
      const panel = await region("Match time");
      await user.click(await within(panel).findByRole("button", { name: "Set the time" }));
      expect(document.activeElement).toBe(dayButton("Sunday, December 13"));

      await user.click(time("Other time…"));

      expect(names("Day")[0]).toBe("Saturday, December 12");
      expect(document.activeElement).toBe(screen.getByLabelText("Other time"));
    });

    it("says nobody was notified while the season catches up, as the server sends nothing then", async () => {
      openMatch({ inCatchUp: true });
      const user = userEvent.setup();
      const agree = await region("Agree a time with Troi");
      expect(text(part(agree, ".psl-match-foot"))).toBe(
        "Only you and Troi can set it. Either of you can change or clear it until a result is entered."
      );
      await waitFor(() => expect(names("Time")).toEqual(CHIPS));

      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("8:00 PM 9 ET"));
      await user.click(saveButton());
      expect(text(await findStepDialog("Save agreed time"))).not.toContain("notification");
      await confirmStep(user, "Save agreed time");
      expect(text(await screen.findByText(/^Agreed time saved/))).toBe(
        "Agreed time saved: Tue, Dec 15, 8:00 PM CST (9:00 PM for Troi)."
      );
    });

    it("leaves the picker out of an archived season's unplayed match, as the server refuses a time then (#914)", async () => {
      const frozen = "Results can't change once the season is archived.";
      openMatch({
        onRequest: (_method, path) =>
          path === "/seasons/season-1" ? jsonResponse(seasonEnvelope("member", "archived")) : undefined,
        result: { result: null, locked_reason: frozen }
      });

      expect(await screen.findByText(frozen)).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Agree a time with Troi" })).toBeNull();
      expect(screen.queryByRole("radiogroup", { name: "Day" })).toBeNull();
    });

    it("still shows an active season's unplayed match the picker (#914)", async () => {
      openMatch({
        onRequest: (_method, path) =>
          path === "/seasons/season-1" ? jsonResponse(seasonEnvelope("member", "active")) : undefined
      });

      await region("Agree a time with Troi");
      await waitFor(() => expect(names("Day")).toHaveLength(7));
    });

    it("draws the picker in the mockup's sizes (frame 1)", async () => {
      openMatch();
      const user = userEvent.setup();
      const agree = await region("Agree a time with Troi");
      await waitFor(() => expect(names("Time")).toEqual(CHIPS));
      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("8:00 PM 9 ET"));

      const PICKED: Look[] = [
        [["background", "background-color"], "var(--psl-gold-soft)"],
        ["border-color", "var(--psl-gold)"],
        ["box-shadow", "inset 0 0 0 1px var(--psl-gold)"],
        ["color", "var(--accent-gold-hover)"]
      ];
      expect(wrongLooks(part(agree, ".psl-match-picker"), [["gap", "0.875rem"]])).toEqual([]);
      const label = part(agree, ".psl-match-pick-label");
      expect(
        wrongLooks(label, [["font-size", "0.8125rem"], ["gap", "0.5rem"], ["margin-bottom", "0.375rem"], ["color", "var(--psl-text-muted)"]])
      ).toEqual([]);
      expect(wrongLooks(part(label, "b"), [["font-size", "0.84375rem"], ["font-weight", "600"]])).toEqual([]);

      const day = dayButton("Wednesday, December 16").closest("label") as HTMLElement;
      const dayLook: Look[] = [
        ["height", "3.5rem"],
        ["font-size", "0.71875rem"],
        ["line-height", "1"],
        ["border-radius", "8px"],
        ["border", "1px solid var(--border-color-strong)"],
        [["background", "background-color"], "var(--bg-secondary)"],
        ["color", "var(--psl-text-muted)"]
      ];
      expect(wrongLooks(day, dayLook)).toEqual([]);
      expect(wrongLooks(day.parentElement, [["gap", "0.375rem"]])).toEqual([]);
      expect(
        wrongLooks(part(day, "b"), [["font-size", "1.0625rem"], ["font-family", "var(--psl-font-display)"], ["font-weight", "600"]])
      ).toEqual([]);
      const pickedDay = dayButton("Tuesday, December 15").closest("label") as HTMLElement;
      expect(wrongLooks(pickedDay, PICKED)).toEqual([]);
      expect(wrongLooks(part(pickedDay, "b"), [["color", "inherit"]])).toEqual([]);
      expect(wrongLooks(dayButton("Sunday, December 13").closest("label"), [["opacity", "0.5"]])).toEqual([]);
      expect(
        wrongLooks(part(agree, ".psl-match-today"), [
          ["top", "-0.625rem"],
          ["height", "1rem"],
          ["font-size", "0.625rem"],
          ["font-weight", "700"],
          [["background", "background-color"], "var(--psl-gold)"],
          ["color", "var(--interactive-text)"]
        ])
      ).toEqual([]);

      const chip = time("6:00 PM 7 ET").closest("label") as HTMLElement;
      expect(
        wrongLooks(chip, [["height", "2.125rem"], ["padding", "0 0.8125rem"], ["border-radius", "17px"], ["font-size", "0.84375rem"]])
      ).toEqual([]);
      expect(wrongLooks(part(chip, "small"), [["font-size", "0.71875rem"], ["color", "var(--psl-text-muted)"]])).toEqual([]);
      expect(wrongLooks(time("8:00 PM 9 ET").closest("label"), PICKED)).toEqual([]);
      for (const soft of ["Just the day", "Other time…"]) {
        expect(wrongLooks(time(soft).closest("label"), [["color", "var(--psl-text-muted)"]]), soft).toEqual([]);
      }

      const box = part(agree, ".psl-match-summary");
      expect(
        wrongLooks(box, [
          ["padding", "0.75rem 0.875rem"],
          ["gap", "0.875rem"],
          ["border-radius", "10px"],
          ["border", "1px solid var(--border-color-strong)"],
          [["background", "background-color"], "var(--field-bg)"]
        ])
      ).toEqual([]);
      const [when, theirs, opens] = [...part(box, ".psl-match-when").children];
      expect(wrongLooks(when, [["font-size", "0.96875rem"], ["font-weight", "600"]])).toEqual([]);
      expect(wrongLooks(theirs, [["font-size", "0.78125rem"], ["color", "var(--psl-text)"]])).toEqual([]);
      expect(wrongLooks(opens, [["font-size", "0.78125rem"], ["color", "var(--psl-text-muted)"]])).toEqual([]);
      expect(saveButton().className).toBe("button is-primary");
    });

    it("draws the empty summary, the typed time and the agreed card in the mockup's sizes (frames 2 and 3)", async () => {
      openMatch();
      const user = userEvent.setup();
      await region("Agree a time with Troi");
      expect(
        wrongLooks(part(document.body, ".psl-match-summary b"), [["color", "var(--psl-text-muted)"], ["font-weight", "500"]])
      ).toEqual([]);
      await user.click(time("Other time…"));
      expect(wrongLooks(screen.getByLabelText("Other time"), [["width", "8.75rem"]])).toEqual([]);
      expect(wrongLooks(part(document.body, ".psl-match-other"), [["margin-top", "0.5rem"], ["gap", "0.625rem"]])).toEqual([]);

      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("Just the day"));
      await user.click(saveButton());
      await confirmStep(user, "Save agreed time");
      const card = await waitFor(() => part(document.body, ".psl-match-agreed"));
      expect(wrongLooks(card, [["padding", "0.75rem 1.125rem 1rem"], ["gap", "0.875rem"]])).toEqual([]);
      expect(wrongLooks(part(card, "b"), [["font-size", "1rem"], ["font-weight", "700"]])).toEqual([]);
      expect(wrongLooks(part(card, ".psl-match-when"), [["gap", "0.1875rem"]])).toEqual([]);
      expect(screen.getByRole("button", { name: "Clear time" }).className).toContain("is-ghost");
    });

    it("fits the whole pick on a phone, and says when the week ends once a time is agreed (frame 5)", async () => {
      onPhone();
      openMatch();
      const user = userEvent.setup();
      const agree = await region("Agree a time with Troi");
      await waitFor(() => expect(names("Time")).toEqual(CHIPS));
      expect(text(part(agree, ".psl-match-lead"))).toBe(
        "Result entry opens at the time you agree. Pick a day, then a time."
      );
      await user.click(dayButton("Tuesday, December 15"));
      await user.click(time("8:00 PM 9 ET"));
      expect(summary()).toEqual(["Tue, Dec 15 at 8:00 PM CST", "9:00 PM for Troi (EST)"]);

      const day = dayButton("Tuesday, December 15").closest("label") as HTMLElement;
      expect(
        wrongLooks(day, [["height", "3.125rem"], ["font-size", "0.65625rem"], ["border-radius", "7px"]], PHONE_VIEWPORT)
      ).toEqual([]);
      expect(wrongLooks(day.parentElement, [["gap", "0.25rem"]], PHONE_VIEWPORT)).toEqual([]);
      expect(wrongLooks(part(day, "b"), [["font-size", "0.9375rem"]], PHONE_VIEWPORT)).toEqual([]);
      expect(shown(day)).toEqual(["Tue15Dec", "Tue15"]);
      expect(shown(time("8:00 PM 9 ET").closest("label") as HTMLElement).map((name) => name.replace(/\s/g, " ").trim())).toEqual([
        "8:00 PM 9 ET",
        "8:00 PM"
      ]);
      expect(wrongLooks(part(agree, ".psl-match-summary"), [["padding", "0.625rem 0.75rem"]], PHONE_VIEWPORT)).toEqual([]);
      expect(wrongLooks(saveButton(), [["flex", "1 1 100%"]], PHONE_VIEWPORT)).toEqual([]);
      for (const selector of [".psl-match-panel-head", ".psl-match-lead", ".psl-match-body", ".psl-match-foot"]) {
        expect(
          wrongLooks(part(agree, selector), [["padding-left", "0.875rem"], ["padding-right", "0.875rem"]], PHONE_VIEWPORT),
          selector
        ).toEqual([]);
      }

      await user.click(saveButton());
      await confirmStep(user, "Save agreed time");
      const card = await region("Match time");
      expect(lines(part(card, ".psl-match-when"))).toEqual([
        "Tue, Dec 15 at 8:00 PM CST",
        "That's 9:00 PM for Troi (EST)",
        "Set by you · Result entry opens then"
      ]);
      expect(shownText(part(card, ".psl-match-panel-head"), PHONE_VIEWPORT)).toContain("Agreed");
      expect(wrongLooks(part(card, ".psl-match-agreed"), [["flex-direction", "column"], ["align-items", "stretch"]], PHONE_VIEWPORT)).toEqual([]);
      expect(wrongLooks(screen.getByRole("button", { name: "Change time" }), [["flex", "1"]], PHONE_VIEWPORT)).toEqual([]);
      expect(wrongLooks(screen.getByRole("button", { name: "Clear time" }), [["flex", "none"]], PHONE_VIEWPORT)).toEqual([]);
      // A phone's band gives its line to the agreed time, so the card keeps the day to play by.
      expect(text(part(document.body, ".psl-match-band .psl-match-meta"))).not.toContain("Dec 19");
      expect(text(within(card).getByText("Week ends").nextElementSibling)).toBe("Sat, Dec 19, 10:59 PM");
    });
  });
});

describe("playoff page states (#748)", () => {
  type Answer = () => Promise<Response> | Response;
  const LOAD_FAILED = "We couldn't load the playoffs.";
  const bracketPath = "/seasons/season-1/playoffs/bracket-1";

  function refusal(code: string, message: string, status = 404): Answer {
    return () => jsonResponse({ error: { code, message } }, { status });
  }

  const notPublished = refusal("playoff_not_published", "The playoff bracket isn't published yet.");
  const notFound = refusal("playoff_not_found", "Playoff not found.");

  type BracketMatch = Record<string, unknown>;

  function bracketWith(
    status: "draft" | "finalized" | "published",
    {
      id = "bracket-1",
      matches,
      resultActivityStarted = null
    }: {
      id?: string;
      matches?: (match: BracketMatch) => BracketMatch[];
      resultActivityStarted?: boolean | null;
    } = {}
  ): Answer {
    const envelope = playoffBracketEnvelope(status) as {
      playoff_bracket: { id: string; matches: BracketMatch[]; result_activity_started?: boolean | null };
    };
    envelope.playoff_bracket.id = id;
    envelope.playoff_bracket.result_activity_started = resultActivityStarted;
    if (matches) {
      envelope.playoff_bracket.matches = matches(envelope.playoff_bracket.matches[0]);
    }
    return () => jsonResponse(envelope);
  }

  // Answers by the end of the address; the playoff reads differ from test to test. Both views read the bracket, and a
  // published one its frozen regular season (#746).
  function playoffFetch(
    playoffs: Record<string, Answer>,
    {
      role = "member",
      season = {},
      status = "active"
    }: { role?: "commissioner" | "member"; season?: Record<string, unknown>; status?: string } = {}
  ) {
    const envelope = seasonEnvelope(role, status) as { season: Record<string, unknown> };
    Object.assign(envelope.season, season);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) {
        return verifiedUserResponse();
      }
      if (url.endsWith("/seasons/season-1")) {
        return jsonResponse(envelope);
      }
      if (url.includes("/participants")) {
        return jsonResponse(participantsResponse(role === "commissioner"));
      }
      const read = Object.keys(playoffs).find((path) => url.endsWith(`/seasons/season-1${path}`));
      if (read) {
        return playoffs[read]();
      }
      if (url.endsWith("/playoffs/bracket-1/regular-season")) {
        return jsonResponse(regularSeasonSnapshotEnvelope());
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  function readsOf(fetchMock: ReturnType<typeof playoffFetch>, path: string): number {
    return fetchMock.mock.calls.filter(([input]) => String(input).endsWith(`/seasons/season-1${path}`)).length;
  }

  function descriptionOf(button: HTMLElement): string | null | undefined {
    return document.getElementById(button.getAttribute("aria-describedby") ?? "")?.textContent;
  }

  it.each([
    ["bracket", bracketPath],
    ["regular season", `${bracketPath}/regular-season`]
  ])("tells a member the bracket isn't out yet, with the format, on the %s view", async (_view, path) => {
    playoffFetch({ "/playoffs/bracket-1": notPublished }, { season: { active_participant_count: 9 } });

    renderAt(path);

    expect(await screen.findByRole("heading", { name: "The bracket isn't out yet" })).toBeTruthy();
    expect(
      screen.getByText(
        "All players make the playoffs. With 9 players: play-in 8 vs 9, then an 8-player bracket. You'll get a notification when it's published."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Playoff bracket" })).toBeNull();
    expect(headingProblems()).toEqual([]);
  });

  it.each([
    ["bracket", bracketPath],
    ["regular season", `${bracketPath}/regular-season`]
  ])("promises no bracket for an archived season's draft on the %s view", async (_view, path) => {
    playoffFetch({ "/playoffs/bracket-1": notPublished }, { status: "archived" });

    renderAt(path);

    expect(await screen.findByRole("heading", { name: "The bracket isn't published" })).toBeTruthy();
    expect(screen.getByText("The season is archived, so its bracket won't be published.")).toBeTruthy();
    expect(screen.queryByText("The bracket isn't out yet")).toBeNull();
    expect(screen.queryByText(/All players make the playoffs/)).toBeNull();
    expect(screen.queryByText(/notification when it's published/)).toBeNull();
  });

  it.each([
    ["no matches", () => []],
    [
      "only matches that decide no place",
      (match: BracketMatch) => [{ ...match, label: "Semifinal 1", winner_place: null, loser_place: null }]
    ]
  ])("keeps Finalize season off, with the reason, for a bracket with %s", async (_case, matches) => {
    playoffFetch({ "/playoffs/bracket-1": bracketWith("published", { matches }) }, { role: "commissioner" });

    renderAt(bracketPath);

    const finalize = await screen.findByRole<HTMLButtonElement>("button", { name: "Finalize season" });
    expect(finalize.disabled).toBe(true);
    expect(descriptionOf(finalize)).toBe(
      "This bracket has no placement matches, so the season can't be finalized."
    );
  });

  it("says how many placement matches keep Finalize season off", async () => {
    playoffFetch(
      {
        "/playoffs/bracket-1": bracketWith("published", {
          matches: (match) => [
            match,
            { ...match, id: "playoff-match-2", label: "3rd Place", match_id: "match-6", winner_place: 3, loser_place: 4 },
            { ...match, id: "playoff-match-3", label: "Semifinal 1", match_id: "match-7", winner_place: null, loser_place: null }
          ]
        })
      },
      { role: "commissioner" }
    );

    renderAt(bracketPath);

    const finalize = await screen.findByRole<HTMLButtonElement>("button", { name: "Finalize season" });
    expect(finalize.disabled).toBe(true);
    expect(descriptionOf(finalize)).toBe("Opens when every place is decided: 2 placement matches left.");
    // No result yet, so approval can still be reopened.
    const reopen = screen.getByRole<HTMLButtonElement>("button", { name: "Reopen playoff approval" });
    expect(reopen.disabled).toBe(false);
    expect(reopen.hasAttribute("aria-describedby")).toBe(false);
  });

  it("counts one placement match left in the singular", async () => {
    playoffFetch({ "/playoffs/bracket-1": bracketWith("published") }, { role: "commissioner" });

    renderAt(bracketPath);

    expect(
      descriptionOf(await screen.findByRole("button", { name: "Finalize season" }))
    ).toBe("Opens when every place is decided: 1 placement match left.");
  });

  it("opens Finalize season with no reason once every place is decided", async () => {
    playoffFetch(
      {
        "/playoffs/bracket-1": bracketWith("published", {
          matches: (match) => [
            { ...match, loser_user_id: "user-2", result_status: "confirmed", winner_user_id: "user-1" }
          ]
        })
      },
      { role: "commissioner" }
    );

    renderAt(bracketPath);

    const finalize = await screen.findByRole<HTMLButtonElement>("button", { name: "Finalize season" });
    expect(finalize.disabled).toBe(false);
    expect(finalize.hasAttribute("aria-describedby")).toBe(false);
    expect(screen.queryByText(/Opens when every place is decided/)).toBeNull();
  });

  it.each([
    // A withdrawn or reset entry leaves its match "tbd": only the server's own answer turns Reopen off.
    ["tbd", true, true],
    ["entered", true, true],
    ["tbd", false, false],
    // Read as a member would: the server's check still decides.
    ["tbd", null, false]
  ])("with match status %s and result activity %s, Reopen playoff approval off is %s", async (resultStatus, activity, off) => {
    playoffFetch(
      {
        "/playoffs/bracket-1": bracketWith("published", {
          matches: (match) => [{ ...match, result_status: resultStatus }],
          resultActivityStarted: activity
        })
      },
      { role: "commissioner" }
    );

    renderAt(bracketPath);

    const reopen = await screen.findByRole<HTMLButtonElement>("button", { name: "Reopen playoff approval" });
    expect(reopen.disabled).toBe(off);
    expect(descriptionOf(reopen)).toBe(
      off ? "A playoff result is recorded, so approval can't be reopened." : undefined
    );
  });

  it.each([
    ["member", "completed", false],
    ["commissioner", "completed", true],
    // Nothing is left to archive.
    ["commissioner", "archived", false]
  ] as const)("a finalized bracket's archive line for a %s of a %s season shows: %s", async (role, status, shows) => {
    playoffFetch({ "/playoffs/bracket-1": bracketWith("finalized") }, { role, status });

    renderAt(bracketPath);

    expect(await screen.findByRole("heading", { name: "Commissioner is the Friday Sealed champion" })).toBeTruthy();
    expect(screen.queryByText("Next: archive the season in the Commissioner portal") !== null).toBe(shows);
    expect(screen.queryByText(/Archive eligibility/)).toBeNull();
  });

  it("holds the bracket's space while the page loads", async () => {
    playoffFetch({ "/playoffs/bracket-1": () => new Promise<Response>(() => undefined) });

    renderAt(bracketPath);

    expect((await screen.findByText("Loading the playoffs…")).getAttribute("role")).toBe("status");
    expect(document.querySelectorAll(".psl-playoff-loading .psl-skeleton").length).toBeGreaterThan(0);
    expect(seasonPageCssRule(".psl-playoff-loading")).toContain("min-height");
  });

  it.each([
    ["bracket", bracketPath, "/playoffs/bracket-1", bracketWith("published"), "Playoff bracket"],
    [
      "regular season",
      `${bracketPath}/regular-season`,
      "/playoffs/bracket-1/regular-season",
      () => jsonResponse(regularSeasonSnapshotEnvelope()),
      "Final standings"
    ]
  ])("a failed load of the %s view offers Try again and Back to season", async (_view, path, read, loaded, heading) => {
    const user = userEvent.setup();
    let answer: Answer = refusal("internal_error", "Database exploded.", 500);
    playoffFetch({ "/playoffs/bracket-1": bracketWith("published"), [read]: () => answer() });

    renderAt(path);

    expect((await screen.findByRole("alert")).textContent).toContain(LOAD_FAILED);
    expect(screen.getByRole("link", { name: "Back to season" }).getAttribute("href")).toBe("/seasons/season-1");

    answer = loaded;
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The app's routes always give both ids, so the page is rendered without its route.
  it.each([
    ["bracket", "bracket"],
    ["regular season", "regular-season"]
  ] as const)("the %s view of an address with no ids says it couldn't load, before and after Try again", async (_view, view) => {
    const user = userEvent.setup();
    render(
      <MemoryDataRouter initialEntries={["/"]}>
        <PlayoffPage view={view} />
      </MemoryDataRouter>
    );

    expect((await screen.findByRole("alert")).textContent).toContain(LOAD_FAILED);
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(screen.getByRole("alert").textContent).toContain(LOAD_FAILED);
    expect(screen.queryByText("Loading the playoffs…")).toBeNull();
    // With no season there is no page to go back to.
    expect(screen.queryByRole("link", { name: "Back to season" })).toBeNull();
  });

  it.each([
    ["bracket", ""],
    ["regular season", "/regular-season"]
  ])("a malformed playoff id on the %s view doesn't ask to check a form's fields", async (_view, suffix) => {
    playoffFetch({ "/playoffs/not-a-uuid": refusal("validation_error", "Request validation failed.", 422) });

    renderAt(`/seasons/season-1/playoffs/not-a-uuid${suffix}`);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(LOAD_FAILED);
    expect(alert.textContent).not.toContain("highlighted fields");
  });

  it("keeps the server's own reason for a refused load, without looking for another bracket", async () => {
    const message = "You do not have access to this playoff bracket.";
    const fetchMock = playoffFetch({ "/playoffs/bracket-1": refusal("forbidden", message, 403) });

    renderAt(bracketPath);

    expect((await screen.findByRole("alert")).textContent).not.toContain(LOAD_FAILED);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to season" })).toBeTruthy();
    expect(readsOf(fetchMock, "/playoffs")).toBe(0);
  });

  it.each([
    ["bracket", "", "Playoff bracket"],
    ["regular season", "/regular-season", "Final standings"]
  ])("a dead link's %s view opens the season's current bracket at its own address", async (_view, suffix, heading) => {
    const onPathChange = vi.fn();
    const fetchMock = playoffFetch({
      "/playoffs": bracketWith("published", { id: "bracket-2" }),
      "/playoffs/bracket-1": notFound,
      "/playoffs/bracket-2": bracketWith("published", { id: "bracket-2" }),
      "/playoffs/bracket-2/regular-season": () => jsonResponse(regularSeasonSnapshotEnvelope())
    });

    renderAt(`${bracketPath}${suffix}`, onPathChange);

    expect(await screen.findByRole("heading", { name: heading })).toBeTruthy();
    expect(onPathChange).toHaveBeenLastCalledWith(`/seasons/season-1/playoffs/bracket-2${suffix}`, "REPLACE");
    expect(readsOf(fetchMock, "/playoffs")).toBe(1);
  });

  it.each([
    ["the season has no current bracket", notFound],
    // The season names the very bracket its own address can't find: no loop.
    ["the season's current bracket is the missing one", bracketWith("published")]
  ])("a dead link says Playoff not found. when %s", async (_case, current) => {
    const fetchMock = playoffFetch({ "/playoffs": current, "/playoffs/bracket-1": notFound });

    renderAt(bracketPath);

    expect((await screen.findByRole("alert")).textContent).toContain("Playoff not found.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to season" })).toBeTruthy();
    expect(readsOf(fetchMock, "/playoffs/bracket-1")).toBe(1);
  });
});
