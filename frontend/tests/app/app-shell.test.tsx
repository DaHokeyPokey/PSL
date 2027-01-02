/// <reference types="node" />

import { lazy, useEffect, type ReactNode } from "react";
import { Route, Routes, useLocation, useNavigate, type InitialEntry } from "react-router-dom";
import { MemoryDataRouter } from "../dataRouter";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { readFileSync } from "node:fs";

import { AppShell, SEASON_LINK_STORAGE_KEY } from "../../src/app/AppShell";
import { timeZoneName } from "../../src/app/formatTime";
import { unreadBadgeCount } from "../../src/components/UnreadBadge";
import { loadProfileUnreadBadge } from "../../src/features/profile/profileUnreadBadge";
import { AppRoutes } from "../../src/routes/AppRoutes";
import {
  DESKTOP_VIEWPORT,
  PHONE_VIEWPORT,
  browserCascade,
  browserCascadedValue,
  cascadedValue,
  cssRules,
  declarations,
  inheritedValue,
  shownText
} from "../cssCascade";
import { headingProblems } from "../headings";
import { switchTimeZone } from "../timeZone";

// These tests cover the user menu's sign-in profile load, which tests/setup.ts leaves out.
vi.unmock("../../src/api/profile");

const appStyles = readFileSync("src/styles/app.css", "utf-8");
const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");

// The last app.css rule with exactly this selector, as written, or "" when there is none.
function cssRule(selector: string): string {
  const rules = normalizedAppStyles.split(`\n${selector} {\n`).slice(1);
  return rules.length === 0 ? "" : rules[rules.length - 1].split("\n}")[0];
}

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(
  displayName = "Planeswalker",
  permissions: string[] = [],
  titles: string[] = [],
  timezone: string | null = null,
  roles: string[] = ["member"]
): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "player@example.test",
      username: "planeswalker",
      display_name: displayName,
      email_verified: true,
      disabled: false,
      roles,
      permissions,
      titles,
      timezone
    }
  });
}

function profileResponse({
  avatarUrl = null,
  username = "planeswalker",
  selectedTitle = null,
  currentSeason,
  priceCurrency = "usd",
  timezone = null
}: {
  avatarUrl?: string | null;
  priceCurrency?: string;
  username?: string;
  selectedTitle?: { id: string; name: string } | null;
  currentSeason?: Record<string, unknown>;
  timezone?: string | null;
} = {}): Response {
  return jsonResponse({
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
      current_season:
        currentSeason ?? {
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
        career_wins: 1,
        career_losses: 1,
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
  });
}

function seasonInviteNotificationResponse(
  status = "unread",
  inviteActionable: boolean | null = true
): Record<string, unknown> {
  return {
    id: "notification-1",
    season_id: "season-1",
    actor_user_id: "user-2",
    type: "season_invite",
    status,
    title: "Season invite: Friday Sealed",
    body: "You were invited to Friday Sealed.",
    resource_type: "season_invite",
    resource_id: "invite-1",
    invite_actionable: inviteActionable,
    season_name: "Friday Sealed",
    actor_name: "Commander",
    metadata: {
      invited_by_display_name: "Commander",
      invited_by_username: "commish",
      season_name: "Friday Sealed"
    },
    read_at: status === "read" ? "2026-06-25T13:00:00Z" : null,
    archived_at: null,
    created_at: "2026-06-25T12:00:00Z"
  };
}

// A notifications server for paging (#641): unread newest first, pageSize to a page (the real one: 25), and a
// read leaves the unread list as soon as it arrives. The test sets the order things land in: with holdPages or
// holdReads set, a request does its work at once but replies only on release(); with delayReads set, a read
// reaches the server (and replies) only on release(). Releases go in the order the requests were sent.
function unreadNotificationServer(count: number, pageSize = 25) {
  const notice = (n: number) => ({
    id: `notification-${n}`,
    season_id: "season-1",
    actor_user_id: "user-2",
    type: "season_finalized",
    status: "unread",
    title: "Season finalized",
    body: null,
    resource_type: "season",
    resource_id: "season-1",
    invite_actionable: null as boolean | null,
    season_name: `Season ${n}`,
    actor_name: "Commander",
    metadata: {},
    read_at: null,
    archived_at: null,
    created_at: "2026-06-25T12:00:00Z"
  });
  const heldReplies: Array<() => void> = [];
  const held = (respond: () => Response) =>
    new Promise<Response>((resolve) => heldReplies.push(() => resolve(respond())));
  const server = {
    unread: Array.from({ length: count }, (_, index) => notice(index + 1)),
    pageOffsets: [] as number[],
    holdPages: false,
    holdReads: false,
    delayReads: false,
    release: () => heldReplies.shift()?.(),
    fetch: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }
      const answer = /^\/api\/v1\/seasons\/invites\/invite-1\/(accept|decline)$/.exec(url);
      if (answer && method === "POST") {
        return jsonResponse(inviteEnvelope(answer[1] === "accept" ? "accepted" : "declined"));
      }
      const page = /^\/api\/v1\/seasons\/notifications\?status=unread&limit=25&offset=(\d+)$/.exec(url);
      if (page && method === "GET") {
        const offset = Number(page[1]);
        server.pageOffsets.push(offset);
        const reply = jsonResponse({
          items: server.unread.slice(offset, offset + pageSize),
          pagination: { limit: 25, offset, has_more: server.unread.length > offset + pageSize }
        });
        return server.holdPages ? held(() => reply) : reply;
      }
      const readId = /^\/api\/v1\/seasons\/notifications\/(notification-\d+)\/read$/.exec(url)?.[1];
      if (readId && method === "POST") {
        const read = () => {
          const readItem = server.unread.find((item) => item.id === readId);
          if (!readItem) {
            throw new Error(`Read of a notification that is not unread: ${readId}`);
          }
          server.unread = server.unread.filter((item) => item !== readItem);
          return jsonResponse({ notification: { ...readItem, status: "read", read_at: "2026-06-25T13:00:00Z" } });
        };
        if (server.delayReads) {
          return held(read);
        }
        const reply = read();
        return server.holdReads ? held(() => reply) : reply;
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    })
  };
  return server;
}

function inviteEnvelope(status = "accepted"): Record<string, unknown> {
  return {
    invite: {
      id: "invite-1",
      season_id: "season-1",
      invitee: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
      invited_by: { id: "user-2", username: "commish", display_name: "Commander" },
      status,
      expires_at: "2099-06-08T12:00:00Z",
      sent_at: "2026-06-25T12:00:00Z",
      resent_at: null,
      accepted_at: status === "accepted" ? "2026-06-25T13:00:00Z" : null,
      declined_at: status === "declined" ? "2026-06-25T13:00:00Z" : null,
      canceled_at: null,
      available_actions: []
    }
  };
}

// The season invite page reads its link's invite first (#754): a pending one it can answer.
function pendingInviteLookupResponse(): Response {
  return jsonResponse({
    invite: {
      status: "pending",
      expires_at: "2099-06-08T12:00:00Z",
      invited_by_display_name: "Commander",
      season: {
        id: "season-1",
        name: "Friday Sealed",
        set_code: "tst",
        season_start_date: null,
        season_end_date: null,
        playoff_start_date: null,
        playoff_end_date: null,
        active_player_count: 1,
        participant_limit: 8,
        initial_pack_count: 6,
        joining_open: true,
        is_full: false
      }
    }
  });
}

function createProfileRouteFetch({
  authDisplayName = "Planeswalker",
  authPermissions = [],
  authTitles = [],
  logoutResponse = () => new Response(undefined, { status: 204 })
}: {
  authDisplayName?: string;
  authPermissions?: string[];
  authTitles?: string[];
  // Answers each POST /auth/logout; throw in it for a request that never reaches the server.
  logoutResponse?: () => Response;
} = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url === "/api/v1/auth/me" && method === "GET") {
      return verifiedUserResponse(authDisplayName, authPermissions, authTitles);
    }

    if (url === "/api/v1/profile/me" && method === "GET") {
      return profileResponse();
    }

    if (url === "/api/v1/profile/me/avatar" && method === "PUT") {
      return profileResponse({ avatarUrl: "/api/v1/profile/me/avatar" });
    }

    if (url === "/api/v1/profile/me" && method === "PATCH") {
      return profileResponse({
        avatarUrl: "/api/v1/profile/me/avatar",
        selectedTitle: { id: "title-2", name: "Draft Master" },
        username: "deckmaster"
      });
    }

    if (url === "/api/v1/auth/logout" && method === "POST") {
      return logoutResponse();
    }

    throw new Error(`Unexpected request: ${method} ${url}`);
  });
}

function failedLogout(): Response {
  throw new TypeError("Failed to fetch");
}

function endedSessionLogout(): Response {
  return jsonResponse({ error: { code: "unauthenticated", message: "Authentication required." } }, { status: 401 });
}

function renderProfileShell(path: InitialEntry = "/profile") {
  return render(
    <MemoryDataRouter initialEntries={[path]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

function playerBLoginResponse(): Response {
  return jsonResponse({
    user: {
      id: "user-2",
      email: "bee@example.test",
      username: "beekeeper",
      display_name: "Bee Keeper",
      email_verified: true,
      disabled: false,
      roles: ["member"],
      permissions: [],
      titles: [],
      timezone: null
    }
  });
}

// Player A logs out from the user menu and player B signs in without a reload.
async function switchToPlayerB(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "Open user menu" }));
  await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
  await confirmStep(user, "Sign out");
  const form = await screen.findByRole("form", { name: "Log in" });
  await user.type(within(form).getByLabelText("Username or email"), "beekeeper");
  await user.type(within(form).getByLabelText("Password"), "correct horse battery");
  await user.click(within(form).getByRole("button", { name: "Log in" }));
  return screen.findByRole("button", { name: "Open user menu" });
}

function seasonTrendPoint(roundLabel: string, isPlayoff: boolean, matchWins: number) {
  return {
    round_label: roundLabel,
    is_playoff: isPlayoff,
    match_wins: matchWins,
    match_losses: 0,
    match_win_rate: "100%",
    game_wins: matchWins * 2,
    game_losses: 0,
    is_forfeit: false
  };
}

function mockSeasonProgressProfile(trend: ReturnType<typeof seasonTrendPoint>[]) {
  const stats = {
    matches_played: 4,
    match_wins: 3,
    match_losses: 1,
    game_wins: 5,
    game_losses: 3,
    match_win_rate: "75%",
    game_win_rate: "63%",
    last_played_at: null
  };
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url === "/api/v1/auth/me" && method === "GET") {
      return verifiedUserResponse();
    }

    if (url === "/api/v1/profile/me" && method === "GET") {
      return profileResponse({
        currentSeason: {
          state: "current",
          season_id: "season-1",
          season_name: "League Season Alpha",
          current_record: "2-1",
          current_win_rate: "67%",
          opponent: null,
          season_progress: {
            matches: [
              {
                match_id: "match-1",
                round_label: "Week 1",
                is_playoff: false,
                is_bye: false,
                opponent_display_name: "Ember Mage",
                result: "W",
                is_forfeit: false,
                game_wins: 2,
                game_losses: 1,
                deck_name: "Izzet Tempo"
              }
            ],
            current_streak_result: "W",
            current_streak: 3,
            trend,
            record: stats,
            current_deck: null,
            pool_progress: { owned_card_names: 120, total_card_names: 281 }
          }
        }
      });
    }

    // The Season tab's details read; the current season shows without it.
    if (url.startsWith("/api/v1/profile/me/seasons/") && method === "GET") {
      return jsonResponse({ error: { code: "profile_season_not_found", message: "Season not found." } }, { status: 404 });
    }

    throw new Error(`Unexpected request: ${method} ${url}`);
  }) as unknown as typeof fetch;
}

const SCOPE_NOTE =
  "Record, standing and win rate count the regular season; game record, streak and trend include playoffs.";

function PathRecorder({ onPathChange }: { onPathChange: (path: string) => void }) {
  const location = useLocation();

  useEffect(() => {
    onPathChange(`${location.pathname}${location.search}`);
  }, [location.pathname, location.search, onPathChange]);

  return null;
}

function renderHomeShell() {
  return render(
    <MemoryDataRouter initialEntries={["/home"]}>
      <AppRoutes />
    </MemoryDataRouter>
  );
}

// Home with this profile season and no unread notifications.
function mockHomeSeason(currentSeason: Record<string, unknown>) {
  mockHome({ currentSeason });
}

// Home's week (#742): a Season 4 player in Week 3 of 9, which runs Sun, Dec 13 to Sat, Dec 19.
const HOME_NOW = new Date("2026-12-15T17:00:00Z");
const HOME_WEEK_STARTS = [
  "2026-11-29",
  "2026-12-06",
  "2026-12-13",
  "2026-12-20",
  "2026-12-27",
  "2027-01-03",
  "2027-01-10",
  "2027-01-17",
  "2027-01-24"
];
const HOME_PLAYER_SEASON = {
  state: "current",
  season_id: "season-1",
  season_name: "Season 4",
  allowed_set: { id: "set-1", code: "trk", name: "Star Trek" },
  allowed_set_display: "Star Trek (TRK)",
  start_date: "2026-11-29",
  deck_size: 40,
  participant_limit: 9,
  current_record: "3-1",
  current_standing: "3rd of 9",
  current_win_rate: "75%",
  packs_remaining: "2 packs (30 cards) left of 15",
  opponent: null,
  has_bye: false,
  message: null
};

function homeSchedulePlayer(id: string, name: string): Record<string, unknown> {
  return { id, username: name.toLowerCase(), display_name: name, avatar_url: null };
}

// Nine weeks; in Week 3 the signed-in player (user-1) plays Troi unless the test changes that match.
function homeScheduleResponse(
  weekThreeMatch: Record<string, unknown> = {},
  participants: Array<Record<string, unknown>> = []
): Response {
  return jsonResponse({
    schedule: {
      id: "schedule-1",
      season_id: "season-1",
      status: "published",
      version: 1,
      published_at: "2026-11-20T12:00:00Z",
      rounds: HOME_WEEK_STARTS.map((start, index) => ({
        id: `round-${index + 1}`,
        round_number: index + 1,
        label: `Round ${index + 1}`,
        round_start_date: start
      })),
      matches: [
        {
          id: "match-2",
          round_number: 2,
          round_label: "Round 2",
          round_start_date: "2026-12-06",
          status: "completed",
          is_bye: false,
          is_main_table: false,
          player_one: homeSchedulePlayer("user-1", "Planeswalker"),
          player_two: homeSchedulePlayer("user-3", "Worf"),
          bye_player: null,
          agreed_match_time_at: null,
          agreed_match_date: null,
          agreed_match_time_set_by_user_id: null,
          result_summary: null
        },
        {
          id: "match-3",
          round_number: 3,
          round_label: "Round 3",
          round_start_date: "2026-12-13",
          status: "scheduled",
          is_bye: false,
          is_main_table: false,
          player_one: homeSchedulePlayer("user-1", "Planeswalker"),
          player_two: homeSchedulePlayer("user-2", "Troi"),
          bye_player: null,
          agreed_match_time_at: null,
          agreed_match_date: null,
          agreed_match_time_set_by_user_id: null,
          result_summary: null,
          ...weekThreeMatch
        }
      ],
      validation: { is_valid: true, blockers: [], expected_rounds: 9, expected_pairings: 1 },
      warnings: [],
      participants
    }
  });
}

// The schedule's word that a result was entered and waits for an answer; it doesn't say who entered it.
const HOME_ENTERED_SUMMARY = {
  result_summary: {
    status: "entered",
    winner_user_id: null,
    player_one_game_wins: null,
    player_two_game_wins: null,
    display_text: "Awaiting confirmation"
  }
};

// Week 3's result as the match page reads it: an entry by this player, waiting for an answer, unless overridden.
function homeMatchResultResponse(entrantId: string, overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({
    result: {
      id: "result-3",
      match_id: "match-3",
      status: "pending",
      winner_user_id: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      attempt_number: 1,
      auto_confirm_at: "2026-12-17T17:00:00Z",
      submissions: [
        {
          id: "submission-1",
          user_id: entrantId,
          kind: "entry",
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          note: null,
          season_deck_id: null,
          season_deck_name: null,
          has_deck: false,
          submitted_deck: null,
          submitted_at: "2026-12-15T15:00:00Z",
          updated_at: "2026-12-15T15:00:00Z"
        }
      ],
      ...overrides
    }
  });
}

// A published four-player bracket with these matches.
function homePlayoffBracket(matches: Array<Record<string, unknown>>): Record<string, unknown> {
  return {
    id: "bracket-1",
    season_id: "season-1",
    status: "published",
    size: 4,
    schedule: {
      id: "playoff-schedule-1",
      season_id: "season-1",
      kind: "playoff",
      status: "published",
      version: 1,
      published_at: "2026-12-14T12:00:00Z"
    },
    generated_at: "2026-12-13T12:00:00Z",
    generated_by_user_id: "user-9",
    published_at: "2026-12-14T12:00:00Z",
    published_by_user_id: "user-9",
    finalized_at: null,
    finalized_by_user_id: null,
    reopened_at: null,
    reopened_by_user_id: null,
    champion_user_id: null,
    seeds: [],
    matches,
    warnings: []
  };
}

function homePlayoffMatch(fields: Record<string, unknown>): Record<string, unknown> {
  return {
    id: `playoff-${String(fields.match_id ?? fields.label)}`,
    round_number: 1,
    match_number: 1,
    label: "Semifinal 1",
    bracket_stage: "semifinal",
    match_id: null,
    player_one_seed_number: 1,
    player_one_user_id: null,
    player_two_seed_number: 4,
    player_two_user_id: null,
    winner_user_id: null,
    loser_user_id: null,
    winner_place: null,
    loser_place: null,
    agreed_match_time_at: null,
    agreed_match_date: null,
    agreed_match_time_set_by_user_id: null,
    result_status: "tbd",
    ...fields
  };
}

function homeNotification(id: number, title: string, createdAt: string): Record<string, unknown> {
  return {
    id: `notification-${id}`,
    season_id: "season-1",
    actor_user_id: "user-2",
    type: "match_time_updated",
    status: "unread",
    title,
    body: null,
    resource_type: "season_match",
    resource_id: "match-3",
    invite_actionable: null,
    season_name: "Season 4",
    actor_name: "Troi",
    metadata: {},
    read_at: null,
    archived_at: null,
    created_at: createdAt
  };
}

// The Weekly Add the season workspace's button reads (#742): the season, then each week's allowance.
function homeWeeklySubmissionResponse(weekNumber: number, openWeeks: number[], lockedWeeks: number[]): Response {
  return jsonResponse(homeWeeklySubmissionBody(weekNumber, openWeeks, lockedWeeks));
}

function homeWeeklySubmissionBody(weekNumber: number, openWeeks: number[], lockedWeeks: number[]): Record<string, unknown> {
  return {
    submission: {
      week_number: weekNumber,
      items: [],
      allowance: {
        week_number: weekNumber,
        allowance_cards: 15,
        submitted_cards: 0,
        remaining_cards: 15,
        season_card_cap: 84,
        season_submitted_cards: 54,
        season_remaining_cards: 30,
        eligible: openWeeks.includes(weekNumber),
        bye_cards: 0,
        open_weeks: openWeeks.map((week) => ({
          week_number: week,
          closes_at: null,
          closes_with: "round_end",
          eligible: true,
          submitted_cards: 0
        })),
        locked_weeks: lockedWeeks.map((week) => ({ week_number: week, submitted_cards: 0 }))
      }
    }
  };
}

// Home with this profile season, the signed-in player's permissions, unread notifications, and the season's
// schedule and Weekly Add. Pins today to Tue, Dec 15 (Week 3) unless pinToday is false.
function mockHome({
  bracket = null,
  currentSeason,
  lockedWeeks = [],
  matchResult,
  notifications = [],
  openWeeks = [3],
  permissions = [],
  phase = "regular_season",
  pinToday = false,
  profile,
  roles,
  schedule = () => homeScheduleResponse(),
  weeklySubmission = "ok"
}: {
  // The published bracket; none answers playoff_not_found.
  bracket?: Record<string, unknown> | null;
  currentSeason?: Record<string, unknown>;
  lockedWeeks?: number[];
  // Week 3's result, read when the schedule says one was entered.
  matchResult?: () => Response | Promise<Response>;
  // Unread notifications, or "error" when they fail to load.
  notifications?: Array<Record<string, unknown>> | "error";
  openWeeks?: number[];
  permissions?: string[];
  // The season's lifecycle phase.
  phase?: string;
  // true for HOME_NOW, or the moment to pin Date to.
  pinToday?: boolean | Date;
  profile?: () => Response | Promise<Response>;
  roles?: string[];
  schedule?: () => Response;
  // "error" when the Weekly Add status fails to load.
  weeklySubmission?: "ok" | "error";
} = {}) {
  if (pinToday) {
    vi.useFakeTimers({ now: pinToday === true ? HOME_NOW : pinToday, toFake: ["Date"] });
  }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";

    if (url === "/api/v1/auth/me" && method === "GET") {
      return verifiedUserResponse("Planeswalker", permissions, [], null, roles);
    }

    if (url === "/api/v1/profile/me" && method === "GET") {
      return profile ? profile() : profileResponse({ currentSeason });
    }

    if (
      url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
      method === "GET"
    ) {
      return notifications === "error"
        ? jsonResponse({ detail: "Internal notification trace" }, { status: 500 })
        : jsonResponse({ items: notifications, pagination: { limit: 25, offset: 0, has_more: false } });
    }

    if (url === "/api/v1/seasons/season-1/schedule?view=published" && method === "GET") {
      return schedule();
    }

    if (url === "/api/v1/seasons/season-1/playoffs" && method === "GET") {
      return bracket
        ? jsonResponse({ playoff_bracket: bracket })
        : jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 });
    }

    if (url === "/api/v1/seasons/season-1/matches/match-3/result" && method === "GET" && matchResult) {
      return matchResult();
    }

    if (url === "/api/v1/seasons/season-1/card-pool/weekly-submission" && method === "PUT") {
      return jsonResponse({ ...homeWeeklySubmissionBody(3, openWeeks, lockedWeeks), deck_changes: [] });
    }

    if (url === "/api/v1/seasons/season-1" && method === "GET") {
      const envelope = seasonDetailsEnvelope() as { season: Record<string, unknown> };
      return jsonResponse({
        season: {
          ...envelope.season,
          name: "Season 4",
          status: "active",
          season_start_date: "2026-11-29",
          current_user_role: "member",
          lifecycle_phase: phase,
          weekly_add_current_week: 3
        }
      });
    }

    const week = /^\/api\/v1\/seasons\/season-1\/card-pool\/weekly-submission\?week_number=(\d+)$/.exec(url)?.[1];
    if (week && method === "GET") {
      return weeklySubmission === "error"
        ? jsonResponse({ detail: "Internal weekly add trace" }, { status: 500 })
        : homeWeeklySubmissionResponse(Number(week), openWeeks, lockedWeeks);
    }

    throw new Error(`Unexpected request: ${method} ${url}`);
  });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

// The Go to tiles' titles, in order.
function homeTileTitles(): string[] {
  const destinations = screen.getByRole("navigation", { name: "League destinations" });
  return Array.from(
    destinations.querySelectorAll(".psl-home-tile-title"),
    (title) => (title.querySelector(".psl-text-long") ?? title).textContent ?? ""
  );
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  document.documentElement.removeAttribute("data-psl-theme");
  document.documentElement.removeAttribute("data-theme");
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AppShell", () => {
  it("keeps the shell visible while a lazy route is pending", async () => {
    let resolveLazyRoute: ((module: { default: () => ReactNode }) => void) | undefined;
    const PendingRoute = lazy(
      () =>
        new Promise<{ default: () => ReactNode }>((resolve) => {
          resolveLazyRoute = resolve;
        })
    );
    globalThis.fetch = createProfileRouteFetch() as unknown as typeof fetch;

    render(
      <MemoryDataRouter initialEntries={["/pending"]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route element={<PendingRoute />} path="/pending" />
          </Route>
        </Routes>
      </MemoryDataRouter>
    );

    expect(await screen.findByRole("navigation", { name: "main navigation" })).toBeTruthy();
    const loading = screen.getByRole("status", { name: "Loading page…" });
    // The mockups' panel with muted text, not Bulma's blue info box (#790).
    expect(loading.className).toBe("box psl-route-loading");
    expect(browserCascadedValue(loading, ["border-color", "border"])).toBe("var(--border-color-strong)");
    expect(browserCascadedValue(loading, "border-radius")).toBe("var(--radius-panel)");
    expect(browserCascadedValue(loading, ["background", "background-color"])).toBe("var(--psl-panel-bg)");
    expect(browserCascadedValue(loading, "color")).toBe("var(--text-secondary)");

    resolveLazyRoute?.({ default: () => <h1>Pending route</h1> });
    expect(await screen.findByRole("heading", { name: "Pending route" })).toBeTruthy();
  });

  it("shows a loading state while the current user request is pending", () => {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;

    renderProfileShell();

    expect(screen.getByRole("status").textContent).toContain("Checking your PSL session");
  });

  // Bulma follows the device's light/dark setting unless <html> carries its data-theme attribute.
  it("pins Bulma's color scheme to the PSL theme after the app renders", () => {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;

    renderProfileShell();

    expect(document.documentElement.getAttribute("data-psl-theme")).toBe("dark");
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
  });

  it("fits the page to a phone's visible screen: 100dvh after the 100vh fallback (#687)", () => {
    // 100vh is the screen without the address bar, so a page that tall overflowed by the bar while it showed.
    expect(cssRule(".psl-app")).toContain("  min-height: 100vh;\n  min-height: 100dvh;\n");
  });

  it("pins Bulma's dark color scheme in index.html before the app loads", () => {
    const indexHtml = readFileSync("index.html", "utf-8");

    expect(indexHtml).toMatch(/<html\b[^>]*\sdata-theme="dark"[^>]*>/);
  });

  it("makes the current season the clear Home focal action", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return jsonResponse({ items: [], pagination: { limit: 25, offset: 0, has_more: false } });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;

    renderHomeShell();

    // A real button, named once (#691): the band's heading names the season.
    const seasonLink = await screen.findByRole("link", { name: "Continue season" });

    expect(seasonLink.className).toContain("button is-primary");
    expect(seasonLink.getAttribute("href")).toBe("/seasons/season-1");
    expect(seasonLink.closest("section")?.getAttribute("aria-labelledby")).toBeTruthy();
    expect(screen.getByRole("region", { name: "League Season Alpha" })).toBe(seasonLink.closest("section"));
    expect(screen.getByRole("navigation", { name: "League destinations" })).toBeTruthy();
  });

  it.each([
    ["current", { state: "current", season_id: "season-1", season_name: "League Season Alpha" }, "/seasons/season-1"],
    ["upcoming", { state: "upcoming", season_id: "season-2", season_name: "Friday Sealed" }, "/seasons/season-2"],
    ["current without an id", { state: "current", season_id: null, season_name: "League Season Alpha" }, null],
    ["none", { state: "none", season_id: null, season_name: null }, null]
  ])("links the Home season card only to a current or upcoming season with an id: %s", async (_case, currentSeason, href) => {
    mockHomeSeason(currentSeason);

    renderHomeShell();

    await screen.findByRole("navigation", { name: "League destinations" });
    await waitFor(() => {
      expect(document.querySelector(".psl-home-season")).not.toBeNull();
      // The loading band has the same class.
      expect(screen.queryByText("Loading your season…")).toBeNull();
    });
    const season = document.querySelector(".psl-home-season");
    // Loaded, not the error band.
    expect(screen.queryByRole("alert")).toBeNull();
    // Regular-season periods are Weeks, not Rounds (#686).
    expect(season?.textContent ?? "").not.toMatch(/round/i);
    const links = Array.from(season?.querySelectorAll("a") ?? []);
    expect(links.map((link) => link.getAttribute("href"))).toEqual(href === null ? [] : [href]);
  });

  // #743: a player who joined only the next season gets it as upcoming while another season runs.
  it("links the Home card and the top bar's Season link to the player's next season while another season runs", async () => {
    mockHomeSeason(UPCOMING_SEASON);

    renderHomeShell();

    const homeCard = await screen.findByRole("link", { name: "View season" });
    expect(homeCard.getAttribute("href")).toBe("/seasons/season-2");
    const seasonLink = await screen.findByRole("link", { name: "Season: Friday Sealed" });
    expect(seasonLink.getAttribute("href")).toBe("/seasons/season-2");
  });

  it("keeps profile loading semantic without painting false content", async () => {
    let resolveProfile: (response: Response) => void = () => {};
    const profilePromise = new Promise<Response>((resolve) => {
      resolveProfile = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        // The menu and the page both load the profile, and a body reads only once.
        return profilePromise.then((response) => response.clone());
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me",
        expect.objectContaining({ credentials: "include" })
      );
    });
    // The shell's menu also loads the profile, so wait for the page itself.
    const loadingProfile = await screen.findByRole("region", { name: "Profile" });
    expect(loadingProfile.getAttribute("aria-busy")).toBe("true");
    expect(document.querySelector(".psl-profile-workspace")).toBeNull();
    expect(screen.queryByRole("heading", { name: "planeswalker" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    await act(async () => {
      resolveProfile(profileResponse());
    });

    expect(await screen.findByRole("heading", { name: "planeswalker" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Profile" }).hasAttribute("aria-busy")).toBe(false);
  });

  it("shows an honest unavailable profile state without false player data", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return jsonResponse({ detail: "Internal profile trace" }, { status: 500 });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;

    renderProfileShell();

    expect(await screen.findByRole("heading", { level: 2, name: "Profile unavailable" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).not.toContain("Internal profile trace");
    expect(screen.queryByRole("heading", { name: "planeswalker" })).toBeNull();
    expect(headingProblems()).toEqual([]);
  });

  it("shows the demo top navbar for authenticated pages", async () => {
    const user = userEvent.setup();
    const fetchMock = createProfileRouteFetch({
      authPermissions: ["season_overview.read"],
      authTitles: ["League Champion", "Draft Master"]
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    // No picture: the player's initials (#683, #707).
    const profilePicture = screen.getByRole("img", { name: "planeswalker profile picture" });
    expect(profilePicture.getAttribute("src")).toMatch(/^data:image\/svg\+xml/);
    expect(
      within(screen.getByRole("tablist", { name: "Profile" }))
        .getAllByRole("tab")
        .map((tab) => tab.textContent)
    ).toEqual(["Dashboard", "Season", "Decks", "Notifications", "Settings"]);
    expect(screen.getByRole("tab", { name: "Dashboard", selected: true })).toBeTruthy();
    // The Dashboard sums the season up in one row; its details are on the Season tab (D-263).
    const summary = screen.getByRole("region", { name: "League Season Alpha · Foundations" });
    expect(within(summary).getByRole("link", { name: "Season details" }).getAttribute("href")).toBe("/profile?tab=season");
    expect(screen.queryByText("Packs remaining")).toBeNull();
    expect(screen.getByRole("img", { name: "Career win rate 60% with 1 win and 1 loss" })).toBeTruthy();
    const vault = screen.getByRole("region", { name: "Vault" });
    expect(within(vault).getByText("Cards available").nextElementSibling?.textContent).toBe("127");
    expect(within(vault).getByText("Decks created").nextElementSibling?.textContent).toBe("3");
    // The backend does not price cards yet, so the value stays hidden.
    expect(within(vault).queryByText("Total value")).toBeNull();
    // A profile with no counted matches shows each dashboard panel's empty state.
    for (const heading of ["League", "Recent form", "Deck spotlight", "Vault"]) {
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    }
    expect(screen.queryByRole("heading", { name: "Win rate by season" })).toBeNull();
    expect(screen.getAllByText("No counted matches yet.")).toHaveLength(1);
    expect(screen.getByText("No season deck has a counted match yet.")).toBeTruthy();
    const league = screen.getByRole("region", { name: "League" });
    expect(within(league).getByText("Best regular season finish")).toBeTruthy();
    expect(within(league).getByRole("img", { name: "Playoff win rate 70% with record 7-3" }).textContent).toBe("70%playoffs");
    expect(within(league).getByText("Playoff record").nextElementSibling?.textContent).toBe("7W - 3L");
    expect(within(league).getByText("Playoff appearances").nextElementSibling?.textContent).toBe("4");
    expect(within(league).getByText("Championships").nextElementSibling?.textContent).toBe("2");
    expect(within(league).getByText("Best playoff finish").nextElementSibling?.textContent).toBe("Champion");
    expect(screen.queryByText("Insights coming soon.")).toBeNull();
    expect(screen.getByText("Insights appear after your first counted matches.")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Settings" }).hasAttribute("disabled")).toBe(false);
    expect(screen.queryByRole("button", { name: "Request a Feature" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Report a Bug" })).toBeNull();
    expect(screen.queryByText("Friday Night Sealed")).toBeNull();
    expect(screen.queryByRole("link", { name: "Return home" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Profile Picture" })).toBeNull();
    const profileEditButton = screen.getByRole("button", { name: "Edit profile" });
    expect(profileEditButton.className).toBe("button");
    expect(profileEditButton.querySelector(".lucide-pencil")).toBeTruthy();
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Profile" }).className).toContain(
      "psl-navbar-page-title"
    );
    const profileHomeLink = within(mainNavigation).getByRole("link", { name: "Home" });
    expect(profileHomeLink.querySelector('img[src="/psl-symbol.png"]')).toBeTruthy();
    expect(screen.queryByRole("link", { name: "PSL" })).toBeNull();
    expect(document.querySelector(".psl-profile-page .psl-mana-row")).toBeNull();
    expect(
      screen.queryByText("Your planeswalker record and vault summary for the Progressive Sealed League.")
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Light Mode" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Logout" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Cards" })).toBeNull();
    const userMenuButton = screen.getByRole("button", { name: "Open user menu" });
    expect(userMenuButton).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Notifications/ })).toBeTruthy();

    await user.click(userMenuButton);
    // The top bar's links are not in it, and on Profile neither are its Notifications and Settings (#690).
    expect(menuLabels()).toEqual(["Logout"]);

    await user.click(profileEditButton);
    const profilePictureEditButton = screen.getByRole("button", { name: "Edit Profile Picture" });
    expect(profilePictureEditButton.querySelector("img.psl-profile-avatar")).toBeTruthy();
    expect(profilePictureEditButton.textContent).toBe("Change picture");
    await user.click(profilePictureEditButton);
    expect(screen.getByRole("dialog", { name: "Edit Profile Picture" })).toBeTruthy();
    await user.upload(
      screen.getByLabelText("Profile picture upload"),
      new File(["avatar"], "avatar.png", { type: "image/png" })
    );
    expect(screen.getByText("Selected: avatar.png")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Upload profile picture" }));
    await confirmStep(user, "Upload picture");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile/me/avatar",
        expect.objectContaining({
          credentials: "include",
          headers: expect.objectContaining({
            Accept: "application/json",
            "Content-Type": "image/png"
          }),
          method: "PUT"
        })
      );
    });
    expect(screen.queryByRole("dialog", { name: "Edit Profile Picture" })).toBeNull();

    const usernameInput = screen.getByLabelText("Username") as HTMLInputElement;
    const titleSelect = screen.getByLabelText("Title") as HTMLSelectElement;
    expect(usernameInput.value).toBe("planeswalker");
    // "No title" is the first Title option (#707).
    expect(Array.from(titleSelect.options).map((option) => option.textContent)).toEqual([
      "No title",
      "League Champion",
      "Draft Master"
    ]);
    // Price currency moved to Settings (#707).
    expect(screen.queryByLabelText("Price currency")).toBeNull();

    await user.clear(usernameInput);
    await user.type(usernameInput, "deckmaster");
    await user.selectOptions(titleSelect, "Draft Master");
    expect(screen.getByRole("button", { name: "Cancel" }).className).toBe("button is-ghost");
    const save = screen.getByRole("button", { name: "Save" });
    expect(save.className).toBe("button is-primary");
    await user.click(save);
    await confirmStep(user, "Save profile summary");

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([url, init]) => url === "/api/v1/profile/me" && init?.method === "PATCH"
      );
      expect(patchCall).toBeTruthy();
      expect(patchCall?.[1]).toEqual(
        expect.objectContaining({
          credentials: "include",
          method: "PATCH"
        })
      );
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        selected_title_id: "title-2",
        username: "deckmaster"
      });
    });
    expect(screen.getByRole("heading", { name: "deckmaster" })).toBeTruthy();
    expect(screen.getByText("Draft Master").className).toBe("psl-profile-chip");
    expect(screen.getByRole("button", { name: "Edit profile" }).querySelector(".lucide-pencil")).toBeTruthy();
  });

  it("asks the leave warning before signing out with unsaved changes, and Stay keeps the session and the edits", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (url === "/api/v1/auth/logout" && method === "POST") {
        return new Response(undefined, { status: 204 });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const logoutCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === "/api/v1/auth/logout").length;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.type(screen.getByLabelText("Current password"), "Current1!");

    // Unsaved changes: Sign out asks the leave warning instead of "Sign out?" (#361).
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    const leaveDialog = await findStepDialog("Leave without saving");
    expect(within(leaveDialog).getByRole("heading", { name: "Leave without saving?" })).toBeTruthy();
    expect(
      within(leaveDialog).getByText("You have unsaved changes to your password change. Leave without saving?")
    ).toBeTruthy();
    expect(within(leaveDialog).getByRole("button", { name: "Leave without saving" }).className).toContain("is-danger");
    expect(screen.queryByText("Sign out?")).toBeNull();

    // Stay keeps the player signed in on the page with the edits.
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(logoutCalls()).toBe(0);
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("Current1!");
    expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();

    // Leave without saving signs out, with no second prompt from the page.
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Leave without saving");

    expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    expect(logoutCalls()).toBe(1);
    expect(await screen.findByText("Signed out.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("changes password from the profile sidebar after a confirm step, then sends the player to sign in again", async () => {
    let failChange = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (url === "/api/v1/auth/password-change" && method === "POST") {
        if (failChange) {
          failChange = false;
          // The server's answer to a wrong current password: a 401 that is not a session that ended (#589).
          return jsonResponse(
            { error: { code: "invalid_credentials", message: "Invalid email/username or password." } },
            { status: 401 }
          );
        }
        return jsonResponse({ message: "Password changed." });
      }

      if (url === "/api/v1/auth/login" && method === "POST") {
        return verifiedUserResponse();
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const changeCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === "/api/v1/auth/password-change").length;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("tabpanel", { name: "Settings" })).toBeTruthy();
    expect(
      screen.getByText("Use 8 to 128 characters. Avoid common, repeated, sequential, or account-related passwords.")
    ).toBeTruthy();
    const newPassword = screen.getByLabelText("New password") as HTMLInputElement;
    expect(newPassword.minLength).toBe(8);
    expect(newPassword.maxLength).toBe(128);
    await user.type(screen.getByLabelText("Current password"), "Current1!");
    await user.type(screen.getByLabelText("New password"), "Passw0rd!");

    // Leaving with a typed password asks first; Stay keeps it (#361).
    await user.click(within(screen.getByRole("navigation", { name: "main navigation" })).getByRole("link", { name: "Home" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to your password change. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect((screen.getByLabelText("New password") as HTMLInputElement).value).toBe("Passw0rd!");

    await user.click(screen.getByRole("button", { name: "Change password" }));
    const dialog = await findStepDialog("Change password");
    expect(within(dialog).getByText("Change your password? You'll use the new password the next time you sign in.")).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(changeCalls()).toBe(0);
    expect((screen.getByLabelText("New password") as HTMLInputElement).value).toBe("Passw0rd!");

    await user.click(screen.getByRole("button", { name: "Change password" }));
    await confirmStep(user, "Change password");
    expect(
      await within(await findStepDialog("Change password")).findByText("Invalid email/username or password.")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();

    // The change ends every session of the player, this one too: the app signs out and says why (#589).
    await confirmStep(user, "Change password");
    expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    expect(await screen.findByText("Password changed. Sign in with your new password.")).toBeTruthy();
    expect(screen.queryByText("Password changed.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open user menu" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(changeCalls()).toBe(2);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/auth/password-change",
      expect.objectContaining({
        body: JSON.stringify({
          current_password: "Current1!",
          new_password: "Passw0rd!"
        }),
        method: "POST"
      })
    );

    // Signing in again comes back to the profile, and the top bar loads the current season's link again.
    await user.type(screen.getByLabelText("Username or email"), "planeswalker");
    await user.type(screen.getByLabelText("Password"), "Passw0rd!");
    await user.click(screen.getByRole("button", { name: "Log in" }));
    expect(await screen.findByRole("heading", { name: "planeswalker" })).toBeTruthy();
    expect(await screen.findByRole("link", { name: "Season: League Season Alpha" })).toBeTruthy();
  });

  it("shows the price currency in Settings, saves a change and reloads it (#707)", async () => {
    // #283: USD is every account's default; the saved choice comes back with the profile.
    let savedCurrency = "usd";
    const baseFetch = createProfileRouteFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/profile/me") {
        if (init?.method === "PATCH") {
          savedCurrency = (JSON.parse(String(init.body)) as { price_currency: string }).price_currency;
        }
        return profileResponse({ priceCurrency: savedCurrency });
      }
      return baseFetch(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const patchBodies = () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === "PATCH")
        .map(([, init]) => JSON.parse(String(init?.body)) as unknown);
    const currencySelect = () => screen.getByLabelText("Price currency") as HTMLSelectElement;
    const saveCurrency = () => screen.getByRole("button", { name: "Save currency" }) as HTMLButtonElement;
    const user = userEvent.setup();

    const firstVisit = renderProfileShell("/profile?tab=settings");
    await screen.findByRole("heading", { name: "Prices" });
    expect(Array.from(currencySelect().options).map((option) => [option.value, option.textContent])).toEqual([
      ["usd", "USD ($)"],
      ["eur", "EUR (€)"]
    ]);
    expect(currencySelect().value).toBe("usd");
    // Saving with nothing changed is off (#685).
    expect(saveCurrency().disabled).toBe(true);

    await user.selectOptions(currencySelect(), "EUR (€)");
    expect(screen.getAllByText("Not saved yet")).toHaveLength(1);
    await user.click(saveCurrency());
    const dialog = await findStepDialog("Save currency");
    expect(within(dialog).getByText("Save your price currency as EUR (€)?")).toBeTruthy();
    await confirmStep(user, "Save currency");
    expect(await screen.findByText("Price currency saved.")).toBeTruthy();
    expect(patchBodies()).toEqual([{ price_currency: "eur" }]);
    expect(currencySelect().value).toBe("eur");
    expect(saveCurrency().disabled).toBe(true);

    firstVisit.unmount();
    renderProfileShell("/profile?tab=settings");
    await screen.findByRole("heading", { name: "Prices" });
    expect(currencySelect().value).toBe("eur");
  });

  it("confirms a profile summary save: Cancel keeps the edits, an error keeps the dialog, Save shows a message", async () => {
    let failPatch = true;
    const baseFetch = createProfileRouteFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/profile/me" && init?.method === "PATCH" && failPatch) {
        failPatch = false;
        return jsonResponse({ error: { code: "username_taken", message: "That username is taken." } }, { status: 409 });
      }
      return baseFetch(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const patchCount = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PATCH").length;
    const user = userEvent.setup();

    renderProfileShell();
    await user.click(await screen.findByRole("button", { name: "Edit profile" }));
    const usernameInput = screen.getByLabelText("Username") as HTMLInputElement;
    await user.clear(usernameInput);
    await user.type(usernameInput, "deckmaster");

    // Leaving with the edit unsaved asks first; Stay keeps it (#361).
    await user.click(within(screen.getByRole("navigation", { name: "main navigation" })).getByRole("link", { name: "Home" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to your profile summary. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("deckmaster");

    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await findStepDialog("Save profile summary");
    expect(within(dialog).getByText("Save your profile summary? Username deckmaster, no title.")).toBeTruthy();
    expect(patchCount()).toBe(0);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("deckmaster");
    expect(patchCount()).toBe(0);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmStep(user, "Save profile summary");
    const errorDialog = await findStepDialog("Save profile summary");
    expect(await within(errorDialog).findByText("That username is taken.")).toBeTruthy();
    expect(screen.queryByText("Profile summary saved.")).toBeNull();

    await confirmStep(user, "Save profile summary");
    expect(await screen.findByText("Profile summary saved.")).toBeTruthy();
    expect(patchCount()).toBe(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "deckmaster" })).toBeTruthy();
  });

  it("confirms a profile picture upload and removal and says so", async () => {
    const baseFetch = createProfileRouteFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/profile/me/avatar" && init?.method === "DELETE") {
        return profileResponse();
      }
      return baseFetch(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const avatarCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === "/api/v1/profile/me/avatar").length;
    const user = userEvent.setup();

    renderProfileShell();
    await user.click(await screen.findByRole("button", { name: "Edit profile" }));
    await user.click(screen.getByRole("button", { name: "Edit Profile Picture" }));
    await user.upload(screen.getByLabelText("Profile picture upload"), new File(["avatar"], "avatar.png", { type: "image/png" }));
    await user.click(screen.getByRole("button", { name: "Upload profile picture" }));
    const uploadDialog = await findStepDialog("Upload picture");
    expect(within(uploadDialog).getByText("Upload avatar.png as your profile picture?")).toBeTruthy();
    expect(avatarCalls()).toBe(0);
    await user.click(within(uploadDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Selected: avatar.png")).toBeTruthy();
    expect(avatarCalls()).toBe(0);

    await user.click(screen.getByRole("button", { name: "Upload profile picture" }));
    await confirmStep(user, "Upload picture");
    expect(await screen.findByText("Profile picture saved.")).toBeTruthy();
    expect(avatarCalls()).toBe(1);
    expect(screen.queryByRole("dialog", { name: "Edit Profile Picture" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Edit Profile Picture" }));
    await user.click(screen.getByRole("button", { name: "Remove profile picture" }));
    const removeDialog = await findStepDialog("Remove picture");
    expect(within(removeDialog).getByText("Remove your profile picture? This can't be undone in the app.")).toBeTruthy();
    expect(within(removeDialog).getByRole("button", { name: "Remove picture" }).className).toContain("is-danger");
    expect(avatarCalls()).toBe(1);
    await user.click(within(removeDialog).getByRole("button", { name: "Remove picture" }));
    expect(await screen.findByText("Profile picture removed.")).toBeTruthy();
    expect(avatarCalls()).toBe(2);
  });

  describe("profile picture dialog keyboard and focus (#710)", () => {
    const pictureDialog = () => screen.queryByRole("dialog", { name: "Edit Profile Picture" });
    const avatarButton = () => screen.getByRole("button", { name: "Edit Profile Picture" });
    const closeButton = () => screen.getByRole("button", { name: "Close profile picture editor" });

    // Avatar saves wait for finish(), so a test can act while one is running.
    async function openPictureDialog({ hasPicture = false } = {}) {
      const baseFetch = createProfileRouteFetch();
      let finish: (response: Response) => void = () => undefined;
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/v1/profile/me/avatar" && init?.method) {
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        }
        if (hasPicture && url === "/api/v1/profile/me") {
          return profileResponse({ avatarUrl: "/api/v1/profile/me/avatar" });
        }
        return baseFetch(input, init);
      }) as unknown as typeof fetch;
      const user = userEvent.setup();
      renderProfileShell();
      await user.click(await screen.findByRole("button", { name: "Edit profile" }));
      await user.click(avatarButton());
      return { finish: (response: Response) => finish(response), user };
    }

    const chooseFile = (user: ReturnType<typeof userEvent.setup>) =>
      user.upload(
        screen.getByLabelText("Profile picture upload"),
        new File(["avatar"], "avatar.png", { type: "image/png" })
      );

    it("closes on Escape, clears the chosen file and returns focus to the avatar", async () => {
      const { user } = await openPictureDialog();
      await chooseFile(user);
      expect(screen.getByText("Selected: avatar.png")).toBeTruthy();

      await user.keyboard("{Escape}");
      expect(pictureDialog()).toBeNull();
      expect(document.activeElement).toBe(avatarButton());

      await user.click(avatarButton());
      expect(screen.queryByText("Selected: avatar.png")).toBeNull();
      await user.click(closeButton());
      expect(document.activeElement).toBe(avatarButton());
    });

    it("returns focus to the avatar when the opening click didn't focus it, as in Safari", async () => {
      const { user } = await openPictureDialog();
      await user.keyboard("{Escape}");
      screen.getByLabelText("Username").focus();
      fireEvent.click(avatarButton());
      expect(document.activeElement).toBe(closeButton());

      await user.keyboard("{Escape}");
      expect(pictureDialog()).toBeNull();
      expect(document.activeElement).toBe(avatarButton());
    });

    it("starts focus on the first control and wraps Tab inside, skipping disabled buttons", async () => {
      const { user } = await openPictureDialog();
      const fileInput = screen.getByLabelText("Profile picture upload");
      expect(document.activeElement).toBe(closeButton());

      // Upload is disabled until a file is chosen, so the file input is the last stop.
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(fileInput);
      await user.tab();
      expect(document.activeElement).toBe(closeButton());

      await chooseFile(user);
      closeButton().focus();
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Upload profile picture" }));
      await user.tab();
      expect(document.activeElement).toBe(closeButton());
    });

    it("stays open with its file on a backdrop click, and Escape still works after it", async () => {
      const { user } = await openPictureDialog();
      await chooseFile(user);
      await user.click(pictureDialog()!.parentElement!);
      expect(pictureDialog()).toBeTruthy();
      expect(screen.getByText("Selected: avatar.png")).toBeTruthy();

      await user.keyboard("{Escape}");
      expect(pictureDialog()).toBeNull();
    });

    it("leaves Escape and Tab to a confirm step open on top", async () => {
      const { user } = await openPictureDialog();
      await chooseFile(user);
      const uploadButton = screen.getByRole("button", { name: "Upload profile picture" });
      await user.click(uploadButton);
      const step = await findStepDialog("Upload picture");
      await user.tab({ shift: true });
      expect(step.contains(document.activeElement)).toBe(true);
      await user.tab();
      expect(step.contains(document.activeElement)).toBe(true);

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("button", { name: "Upload picture" })).toBeNull();
      expect(pictureDialog()).toBeTruthy();
      expect(screen.getByText("Selected: avatar.png")).toBeTruthy();
      expect(document.activeElement).toBe(uploadButton);

      await user.keyboard("{Escape}");
      expect(pictureDialog()).toBeNull();
      expect(document.activeElement).toBe(avatarButton());
    });

    it.each([
      { action: "Upload", done: "Profile picture saved.", hasPicture: false, running: "Uploading profile picture" },
      { action: "Remove", done: "Profile picture removed.", hasPicture: true, running: "Removing profile picture" }
    ])("ignores Escape while $running, then returns focus to the avatar", async ({ action, done, hasPicture, running }) => {
      const { finish, user } = await openPictureDialog({ hasPicture });
      if (action === "Upload") {
        await chooseFile(user);
      }
      await user.click(screen.getByRole("button", { name: `${action} profile picture` }));
      await confirmStep(user, `${action} picture`);
      expect(await screen.findByRole("button", { name: running })).toBeTruthy();

      // Even with focus in the picture dialog, behind the step.
      closeButton().focus();
      await user.keyboard("{Escape}");
      expect(pictureDialog()).toBeTruthy();

      finish(profileResponse());
      expect(await screen.findByText(done)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(avatarButton());
    });

    it.each([
      { action: "Upload", hasPicture: false, running: "Uploading profile picture" },
      { action: "Remove", hasPicture: true, running: "Removing profile picture" }
    ])("keeps the keyboard in the step while $running, and returns it to the dialog after a failure", async ({
      action,
      hasPicture,
      running
    }) => {
      const { finish, user } = await openPictureDialog({ hasPicture });
      await chooseFile(user);
      const opener = screen.getByRole("button", { name: `${action} profile picture` });
      opener.focus();
      await user.keyboard("{Enter}");
      const step = await findStepDialog(`${action} picture`);
      await user.tab();
      expect(document.activeElement).toBe(within(step).getByRole("button", { name: `${action} picture` }));
      await user.keyboard("{Enter}");
      expect(await screen.findByRole("button", { name: running })).toBeTruthy();

      // The step's buttons are all disabled now, so the step itself holds focus.
      expect(document.activeElement).toBe(step);
      await user.tab();
      expect(document.activeElement).toBe(step);
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(step);
      await user.keyboard("{Escape}");
      expect(step.isConnected).toBe(true);
      expect(pictureDialog()).toBeTruthy();

      finish(new Response("{}", { status: 500 }));
      expect(await within(step).findByRole("alert")).toBeTruthy();
      await user.tab();
      expect(document.activeElement).toBe(within(step).getByRole("button", { name: "Cancel" }));
      await user.keyboard("{Enter}");
      expect(step.isConnected).toBe(false);
      expect(document.activeElement).toBe(opener);
      expect(pictureDialog()?.contains(opener)).toBe(true);
      expect(screen.getByText("Selected: avatar.png")).toBeTruthy();
    });
  });

  function timezoneFetchMock(startZone: string | null, patchResponse: () => Response) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse("Planeswalker", [], [], startZone);
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({ timezone: startZone });
      }

      if (url === "/api/v1/profile/me" && method === "PATCH") {
        return patchResponse();
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
  }

  function patchedBody(fetchMock: ReturnType<typeof timezoneFetchMock>): unknown {
    const patch = fetchMock.mock.calls.find(([, init]) => init?.method === "PATCH");
    return JSON.parse(String(patch?.[1]?.body));
  }

  // The browser is pinned to New York, so EST below means the browser's zone and PST the profile's.
  const WINTER = new Date("2026-12-06T02:00:00Z");

  it("asks before Dashboard or Notifications drops an unsaved timezone: Stay keeps it, Leave drops it", async () => {
    const fetchMock = timezoneFetchMock(null, () => profileResponse({ timezone: "America/Los_Angeles" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.selectOptions(screen.getByLabelText("Time zone"), "America/Los_Angeles");

    // Switching tabs would drop the selection, so it asks first (#361, #707); Stay keeps the exact zone.
    for (const name of ["Dashboard", "Notifications", "Season"]) {
      await user.click(screen.getByRole("tab", { name: new RegExp(`^${name}`) }));
      const leaveDialog = await findLeaveDialog();
      expect(within(leaveDialog).getByText("You have unsaved changes to your time zone. Leave without saving?")).toBeTruthy();
      await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
      expect((screen.getByLabelText("Time zone") as HTMLSelectElement).value).toBe("America/Los_Angeles");
    }
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);

    // Leave without saving goes to the Dashboard and drops the selection.
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Leave without saving" }));
    await waitFor(() => expect(screen.queryByLabelText("Time zone")).toBeNull());
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect((screen.getByLabelText("Time zone") as HTMLSelectElement).value).toBe("");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
  });

  it("opens Profile's Settings view from ?view=settings, the user menu's Settings link (#690)", async () => {
    globalThis.fetch = createProfileRouteFetch() as unknown as typeof fetch;

    renderProfileShell("/profile?view=settings");

    expect(await screen.findByLabelText("Time zone")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: /^Notifications/ }).getAttribute("aria-selected")).toBe("false");
  });

  it("warns before leaving or signing out with only an unsaved timezone, and Stay keeps the session and the zone", async () => {
    const fetchMock = timezoneFetchMock(null, () => profileResponse({ timezone: "America/Los_Angeles" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const leaveWarns = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const select = screen.getByLabelText("Time zone") as HTMLSelectElement;
    expect(leaveWarns()).toBe(false);
    await user.selectOptions(select, "America/Los_Angeles");

    // A timezone-only edit warns on refresh, on Sign out and on Home (#361).
    expect(leaveWarns()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    const signOutLeave = await findStepDialog("Leave without saving");
    expect(within(signOutLeave).getByText("You have unsaved changes to your time zone. Leave without saving?")).toBeTruthy();
    await user.click(within(signOutLeave).getByRole("button", { name: "Stay" }));
    expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();
    expect(select.value).toBe("America/Los_Angeles");

    await user.click(screen.getByRole("link", { name: "Go to Home" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to your time zone. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect(select.value).toBe("America/Los_Angeles");

    // A saved timezone no longer warns.
    await user.click(screen.getByRole("button", { name: "Save time zone" }));
    await confirmStep(user, "Save time zone");
    expect(await screen.findByText("Time zone saved.")).toBeTruthy();
    // The saved zone reaches the page's warning through the form's report, a render later.
    await waitFor(() => expect(leaveWarns()).toBe(false));
  });

  it("saves a profile timezone from Settings and shows every time in it at once", async () => {
    const fetchMock = timezoneFetchMock(null, () => profileResponse({ timezone: "America/Los_Angeles" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const select = screen.getByLabelText("Time zone") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(screen.getByText("Saved: your browser's time zone (America/New_York right now)")).toBeTruthy();
    const options = Array.from(select.options);
    expect(options.slice(0, 7).map((option) => option.textContent)).toEqual([
      "Use my browser's time zone (America/New_York)",
      "Eastern (America/New_York)",
      "Central (America/Chicago)",
      "Mountain (America/Denver)",
      "Pacific (America/Los_Angeles)",
      "Alaska (America/Anchorage)",
      "Hawaii (Pacific/Honolulu)"
    ]);
    const values = options.map((option) => option.value);
    expect(new Set(values).size).toBe(values.length);
    expect(values).toContain("Europe/Berlin");
    expect(timeZoneName(WINTER)).toBe("EST");

    await user.selectOptions(select, "America/Los_Angeles");
    await user.click(screen.getByRole("button", { name: "Save time zone" }));
    // Saving confirms first (#361).
    const dialog = await findStepDialog("Save time zone");
    expect(within(dialog).getByText("Save your time zone as Pacific (America/Los_Angeles)?")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
    await confirmStep(user, "Save time zone");

    // The confirmed message is a toast, not inline text.
    expect((await screen.findByText("Time zone saved.")).closest(".psl-toast-notification-success")).toBeTruthy();
    expect(document.querySelector(".psl-auth-form .help.is-success")).toBeNull();
    expect(patchedBody(fetchMock)).toEqual({ timezone: "America/Los_Angeles" });
    expect(select.value).toBe("America/Los_Angeles");
    expect(screen.getByText("Saved: Pacific (America/Los_Angeles)")).toBeTruthy();
    expect(screen.queryByText("Not saved yet")).toBeNull();
    expect((screen.getByRole("button", { name: "Save time zone" }) as HTMLButtonElement).disabled).toBe(true);
    expect(timeZoneName(WINTER)).toBe("PST");

    // Picking another zone shows the unsaved note; the saved zone stays, and the save toast is unchanged.
    await user.selectOptions(select, "America/Denver");
    expect(screen.getByText("Time zone saved.").closest(".psl-toast-notification-success")).toBeTruthy();
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(screen.getByText("Saved: Pacific (America/Los_Angeles)")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save time zone" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("clears the profile timezone with Use my browser's timezone", async () => {
    const fetchMock = timezoneFetchMock("America/Los_Angeles", () => profileResponse({ timezone: null }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    expect(timeZoneName(WINTER)).toBe("PST");
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const select = screen.getByLabelText("Time zone") as HTMLSelectElement;
    expect(select.value).toBe("America/Los_Angeles");

    await user.selectOptions(select, "");
    await user.click(screen.getByRole("button", { name: "Save time zone" }));
    await confirmStep(user, "Save time zone");

    expect(await screen.findByText("Time zone saved.")).toBeTruthy();
    expect(patchedBody(fetchMock)).toEqual({ timezone: null });
    expect(timeZoneName(WINTER)).toBe("EST");
  });

  it("shows the server's error and keeps the old zone when a timezone is refused", async () => {
    const fetchMock = timezoneFetchMock(null, () =>
      jsonResponse(
        { error: { code: "timezone_unknown", message: "That time zone isn't one we know. Pick one from the list." } },
        { status: 422 }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.selectOptions(screen.getByLabelText("Time zone"), "Europe/Berlin");
    await user.click(screen.getByRole("button", { name: "Save time zone" }));
    await confirmStep(user, "Save time zone");

    // Like the page's other saves, a refused value shows the server's reason inside the dialog (#538).
    expect(await within(await findStepDialog("Save time zone")).findByText("That time zone isn't one we know. Pick one from the list.")).toBeTruthy();
    expect(screen.queryByText("Time zone saved.")).toBeNull();
    expect(timeZoneName(WINTER)).toBe("EST");
  });

  it("shows the saved zone and enables Save time zone only for an unsaved change", async () => {
    globalThis.fetch = timezoneFetchMock("America/New_York", () => {
      throw new Error("Nothing is saved in this test.");
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const select = screen.getByLabelText("Time zone") as HTMLSelectElement;
    const saveButton = screen.getByRole("button", { name: "Save time zone" }) as HTMLButtonElement;
    expect(select.value).toBe("America/New_York");
    expect(screen.getByText("Saved: Eastern (America/New_York)")).toBeTruthy();
    expect(screen.queryByText("Not saved yet")).toBeNull();
    expect(saveButton.disabled).toBe(true);

    await user.selectOptions(select, "America/Denver");
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(screen.getByText("Saved: Eastern (America/New_York)")).toBeTruthy();
    expect(saveButton.disabled).toBe(false);

    await user.selectOptions(select, "America/New_York");
    expect(screen.queryByText("Not saved yet")).toBeNull();
    expect(saveButton.disabled).toBe(true);
  });

  it("names the browser's zone when no zone is saved", async () => {
    switchTimeZone("America/Chicago");
    globalThis.fetch = timezoneFetchMock(null, () => {
      throw new Error("Nothing is saved in this test.");
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const select = screen.getByLabelText("Time zone") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(select.options[0].textContent).toBe("Use my browser's time zone (America/Chicago)");
    expect(screen.getByText("Saved: your browser's time zone (America/Chicago right now)")).toBeTruthy();
  });

  it("adds a saved zone this browser does not list, so the select is never blank", async () => {
    // The server accepts any IANA name; this browser lists the zone under its old name, Asia/Calcutta.
    expect(Intl.supportedValuesOf("timeZone")).not.toContain("Asia/Kolkata");
    globalThis.fetch = timezoneFetchMock("Asia/Kolkata", () => {
      throw new Error("Nothing is saved in this test.");
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const select = screen.getByLabelText("Time zone") as HTMLSelectElement;
    expect(select.value).toBe("Asia/Kolkata");
    expect(select.selectedOptions[0]?.textContent).toBe("Asia/Kolkata");
    expect(screen.getByText("Saved: Asia/Kolkata")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save time zone" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("moves the select to the saved zone when the profile reloads with a different one", async () => {
    // Another tab saved Mountain; the profile summary save returns it.
    globalThis.fetch = timezoneFetchMock(null, () =>
      profileResponse({ timezone: "America/Denver", username: "deckmaster" })
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    const select = screen.getByLabelText("Time zone") as HTMLSelectElement;
    expect(select.value).toBe("");

    await user.click(screen.getByRole("button", { name: "Edit profile" }));
    const usernameInput = screen.getByLabelText("Username");
    await user.clear(usernameInput);
    await user.type(usernameInput, "deckmaster");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmStep(user, "Save profile summary");

    expect(await screen.findByRole("heading", { name: "deckmaster" })).toBeTruthy();
    expect(select.value).toBe("America/Denver");
    expect(screen.getByText("Saved: Mountain (America/Denver)")).toBeTruthy();
    expect(screen.queryByText("Not saved yet")).toBeNull();
  });

  it("shows invite notifications from the profile sidebar and keeps selected read details open", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return jsonResponse({
          items: [seasonInviteNotificationResponse()],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }

      if (url === "/api/v1/seasons/notifications/notification-1/read" && method === "POST") {
        return jsonResponse({ notification: seasonInviteNotificationResponse("read") });
      }

      if (url === "/api/v1/seasons/invites/invite-1/accept" && method === "POST") {
        return jsonResponse(inviteEnvelope("accepted"));
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const readCalls = () =>
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/seasons/notifications/notification-1/read")
        .length;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    const message = await screen.findByRole("button", { name: /You're invited to Friday Sealed/ });
    // The list leads with the mockup's invite line, from whoever sent it (#697, #707); the detail keeps its heading.
    expect(message.querySelector(".psl-notification-item-title")?.textContent).toBe("You're invited to Friday Sealed");
    expect(message.querySelector(".psl-notification-item-line")?.textContent).toBe("From Commander");
    // One page with no more: no Load more (#641).
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    await user.click(message);

    // An invite still open to answer stays unread and listed until it is answered (#630).
    const detail = screen.getByRole("article");
    expect(await within(detail).findByRole("button", { name: "Accept invite" })).toBeTruthy();
    expect(within(detail).getByRole("heading", { name: "Friday Sealed – Invite" })).toBeTruthy();
    expect(
      within(detail).getByText("You have been invited to accept or decline this season invite.")
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /You're invited to Friday Sealed/ })).toBeTruthy();
    expect(readCalls()).toBe(0);
    expect(screen.queryByText("Notification marked as read.")).toBeNull();

    await user.click(within(detail).getByRole("button", { name: "Accept invite" }));
    expect(within(await findStepDialog("Accept invite")).getByText("Accept the invite to Friday Sealed – Invite?")).toBeTruthy();
    await confirmStep(user, "Accept invite");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/invites/invite-1/accept",
        expect.objectContaining({ method: "POST" })
      );
    });
    // The answer is a toast now, not inline text (#361).
    expect((await screen.findByText("Invite accepted.")).closest(".psl-toast-notification")).toBeTruthy();
    // Answered, it is marked read and leaves the unread list (#630).
    expect(await screen.findByText("No unread messages.")).toBeTruthy();
    expect(readCalls()).toBe(1);
    expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
  });

  // Home's All notifications asks for the Notifications view (#742); plain /profile stays on the dashboard.
  it.each([
    ["/profile", false],
    ["/profile?view=notifications", true]
  ])("opens %s on the Notifications view only when asked", async (path, opensNotifications) => {
    const server = unreadNotificationServer(3);
    globalThis.fetch = server.fetch as unknown as typeof fetch;

    renderProfileShell(path);

    await screen.findByRole("heading", { name: "planeswalker" });
    const notificationsButton = screen.getByRole("tab", { name: /^Notifications/ });
    if (opensNotifications) {
      const panel = await screen.findByRole("tabpanel", { name: "Notifications" });
      expect(await within(panel).findAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(3);
      expect(notificationsButton.getAttribute("aria-selected")).toBe("true");
    } else {
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 50));
      });
      expect(screen.queryByRole("tabpanel", { name: "Notifications" })).toBeNull();
      expect(notificationsButton.getAttribute("aria-selected")).toBe("false");
    }
  });

  // #790: the mockups draw no count on the top bar's Profile link. Home's Notifications card and Profile tile and the
  // Profile page's Notifications show the unread count; the top bar reads no notifications for one.
  it("keeps the top bar's Profile link free of an unread count, and reads no notifications for it (#790)", async () => {
    const server = unreadNotificationServer(3);
    globalThis.fetch = server.fetch as unknown as typeof fetch;

    renderShellAt("/vault");

    await waitFor(() => {
      expect(server.fetch.mock.calls.map(([input]) => String(input))).toContain("/api/v1/profile/me");
    });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    });
    const primary = screen.getByRole("navigation", { name: "Primary destinations" });
    const link = within(primary).getByRole("link", { name: "Go to Profile" });
    expect(link.textContent).toBe("Profile");
    expect(primary.querySelector(".psl-home-badge")).toBeNull();
    expect(server.fetch.mock.calls.map(([input]) => String(input)).filter((url) => url.includes("/notifications"))).toEqual(
      []
    );
  });

  // #697: each notification says when it came, short as on Home with the full time in the viewer's zone in its title
  // (#707, AID-714), and an unread one has a dot.
  it.each([
    [null, "Jun 25, 2026, 8:00 AM EDT"],
    ["America/Los_Angeles", "Jun 25, 2026, 5:00 AM PDT"]
  ])("shows each notification's time in the viewer's zone (%s) and an unread dot (#697)", async (timezone, time) => {
    // The short time drops the year only within this year, so today is pinned to the notifications' year (#985).
    vi.useFakeTimers({ now: HOME_NOW, toFake: ["Date"] });
    const server = unreadNotificationServer(2);
    // A read one, should the list ever carry one, has no dot.
    server.unread[1] = { ...server.unread[1], status: "read" };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/auth/me"
        ? verifiedUserResponse("Planeswalker", [], [], timezone)
        : server.fetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    const panel = await screen.findByRole("tabpanel", { name: "Notifications" });
    const [unread, read] = await within(panel).findAllByRole("button", { name: /\bSeason \d+\b/ });
    expect(read).toBeTruthy();
    for (const item of [unread, read]) {
      const stamp = item.querySelector("time");
      expect(stamp?.getAttribute("dateTime")).toBe("2026-06-25T12:00:00Z");
      expect(stamp?.getAttribute("title")).toBe(time);
      expect(stamp?.textContent).toBe("Jun 25");
    }
    // The dot is for the eye; a screen reader hears "Unread" first.
    expect(unread.querySelector(".psl-notification-dot")?.className).toBe("psl-notification-dot");
    expect(within(within(panel).getByRole("list", { name: "Messages" })).getByRole("button", { name: /^Unread / })).toBe(
      unread
    );
    expect(read.querySelector(".psl-notification-dot")?.className).toBe("psl-notification-dot is-read");
    expect(within(read).queryByText("Unread")).toBeNull();
  });

  // #697: each one leads with who did what, then the server's own sentence as a one-line preview (it names the match
  // from the reader's side), then the season and when.
  it("words each notification by who did what, then its season and time (#697, #707)", async () => {
    vi.useFakeTimers({ now: HOME_NOW, toFake: ["Date"] });
    const notice = (index: number, fields: Record<string, unknown>) => ({
      id: `notification-${index}`,
      season_id: "season-1",
      actor_user_id: "user-2",
      type: "system",
      status: "unread",
      title: "Notice",
      body: `Message ${index}.`,
      resource_type: null,
      resource_id: null,
      invite_actionable: null,
      season_name: "Friday Sealed",
      actor_name: "Bea",
      metadata: {},
      read_at: null,
      archived_at: null,
      created_at: "2026-06-25T12:00:00Z",
      ...fields
    });
    const noSender = { actor_user_id: null, actor_name: null };
    const cases: Array<[Record<string, unknown>, string]> = [
      // An invite reads as the mockup's, from its sender (#707).
      [{ type: "season_invite", title: "Season invite: Friday Sealed" }, "You're invited to Friday Sealed"],
      [{ type: "invite_declined", title: "Invite declined: Friday Sealed" }, "Bea declined an invite"],
      [
        { type: "match_time_updated", title: "Agreed match time updated", metadata: { agreed_match_date: "2026-12-02" } },
        "Bea set a match time"
      ],
      [
        { type: "match_time_updated", title: "Agreed match time updated", metadata: { agreed_match_date: null } },
        "Bea cleared a match time"
      ],
      // These three kinds carry several events, told apart by their stored titles.
      [{ type: "match_result_entered", title: "Match result entered" }, "Bea entered a result"],
      [{ type: "match_result_entered", title: "Match result edited" }, "Bea edited a result"],
      [{ type: "match_result_entered", title: "Match result withdrawn" }, "Bea withdrew a result"],
      [{ type: "match_result", title: "Match result confirmed" }, "Bea confirmed a result"],
      [{ type: "match_result", title: "Match result resolved" }, "Bea resolved a disputed result"],
      [{ type: "match_result", title: "Match result updated" }, "Bea updated a result"],
      [{ type: "playoffs", title: "Playoff bracket generated" }, "Bea generated the playoff bracket"],
      [{ type: "playoffs", title: "Playoff seeds adjusted" }, "Bea adjusted the playoff seeds"],
      [{ type: "playoffs", title: "Playoffs approved" }, "Bea approved the playoffs"],
      [{ type: "playoffs", title: "Playoff approval reopened" }, "Bea reopened playoff approval"],
      [{ type: "match_dispute", title: "Match result dispute" }, "Bea disputed a result"],
      [{ type: "match_result_reset", title: "Match result reset" }, "Bea reset a result"],
      [{ type: "match_cancelled", title: "Match cancelled" }, "Bea cancelled a match"],
      [{ type: "season_finalized", title: "Season finalized" }, "Bea finalized the season"],
      [{ type: "season_settings_updated", title: "Pack totals changed" }, "Bea changed the pack totals"],
      [{ type: "season_rules_updated", title: "Season rules updated" }, "Bea updated the rules"],
      // A title this page doesn't know, and the kinds no phrase covers, keep the server's title.
      [{ type: "match_result", title: "Match result recalculated" }, "Match result recalculated"],
      [{ type: "invite_capacity_failed", title: "Season full" }, "Season full"],
      [{ type: "result_reminder", title: "Enter your result" }, "Enter your result"],
      // The viewer's own action.
      [{ type: "playoffs", title: "Playoffs approved", actor_user_id: "user-1", actor_name: "Planeswalker" }, "You approved the playoffs"],
      // No sender: plain words, never a blank or "null".
      [{ type: "match_result", title: "Match result confirmed", ...noSender }, "A result was confirmed automatically"],
      [{ type: "match_cancelled", title: "Match cancelled", ...noSender }, "A match was cancelled"],
      // An app-wide notice with no season and no message.
      [{ type: "system", title: "Welcome", season_id: null, season_name: null, body: null, ...noSender }, "Welcome"]
    ];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }
      if (url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" && method === "GET") {
        return jsonResponse({
          items: cases.map(([fields], index) => notice(index, fields)),
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    const panel = await screen.findByRole("tabpanel", { name: "Notifications" });
    const list = await within(panel).findByRole("list", { name: "Messages" });
    const items = await within(list).findAllByRole("button", { name: /^Unread / });
    expect(items.map((item) => item.querySelector(".psl-notification-item-title")?.textContent)).toEqual(
      cases.map(([, phrase]) => phrase)
    );
    // Read in order: unread, who did what, then the season (an invite's sender) and time, in the mockup's two lines;
    // the message itself is in the detail (#707).
    expect(items[0]).toBe(
      within(panel).getByRole("button", {
        name: "Unread You're invited to Friday Sealed From Bea Jun 25"
      })
    );
    expect(items[1]).toBe(within(panel).getByRole("button", { name: "Unread Bea declined an invite Friday Sealed Jun 25" }));
    // With no season there is no stray line.
    const welcome = items[items.length - 1];
    expect(welcome).toBe(within(panel).getByRole("button", { name: "Unread Welcome Jun 25" }));
    expect(welcome.querySelector(".psl-notification-item-line")).toBeNull();
    expect(items[0].querySelector(".psl-notification-item-line")?.textContent).toBe("From Bea");
    expect(panel.textContent).not.toMatch(/null|undefined/);
  });

  // The server's sentences name the match at their end (backend seasons/results.py, shared.py describe()). The list
  // shows the mockup's two lines (#707), so the picked message shows the whole sentence, never cut off.
  it("shows each notification's whole message, so the match at its end is never cut off (#697)", async () => {
    const bodies = [
      "Bea withdrew the result they entered for your Week 3 match vs Bea.",
      "Bea edited the result of your Week 4 match vs Bea: Bea won 2-1. Confirm or dispute it by Jun 29, 2026, 8:00 AM EDT."
    ];
    const notice = (index: number, title: string) => ({
      id: `notification-${index}`,
      season_id: "season-1",
      actor_user_id: "user-2",
      type: "match_result_entered",
      status: "unread",
      title,
      body: bodies[index],
      resource_type: null,
      resource_id: null,
      invite_actionable: null,
      season_name: "Friday Sealed",
      actor_name: "Bea",
      metadata: {},
      read_at: null,
      archived_at: null,
      created_at: "2026-06-25T12:00:00Z"
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }
      if (url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" && method === "GET") {
        return jsonResponse({
          items: [notice(0, "Match result withdrawn"), notice(1, "Match result edited")],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      const read = /^\/api\/v1\/seasons\/notifications\/notification-(\d)\/read$/.exec(url);
      if (read && method === "POST") {
        const index = Number(read[1]);
        return jsonResponse({
          notification: { ...notice(index, index === 0 ? "Match result withdrawn" : "Match result edited"), status: "read" }
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    const panel = await screen.findByRole("tabpanel", { name: "Notifications" });
    const items = await within(panel).findAllByRole("button", { name: /^Unread Bea / });
    expect(items.map((item) => item.querySelector(".psl-notification-item-line")?.textContent)).toEqual([
      "Friday Sealed",
      "Friday Sealed"
    ]);
    // The same sender and the same kind of event: only each message's week and opponent tell them apart, and the
    // picked one shows them in full. app.css lets it wrap: no rule clips it or keeps it, or anything around it, to one
    // line.
    for (const [index, item] of items.entries()) {
      await user.click(item);
      const message = await within(panel).findByRole("article", { name: "Message" });
      const body = await within(message).findByText(bodies[index]);
      expect(cascadedValue(body, "overflow")).toBeUndefined();
      expect(cascadedValue(body, "text-overflow")).toBeUndefined();
      expect(cascadedValue(body, "-webkit-line-clamp")).toBeUndefined();
      for (let element: Element | null = body; element && element !== panel; element = element.parentElement) {
        expect(cascadedValue(element, "white-space")).not.toBe("nowrap");
      }
    }
  });

  // A picked message stays where it was, highlighted, once it is read, until another is picked (#707); only the list
  // and Load more's offset go without it (#641).
  async function expectPickedAndRead(name: RegExp) {
    await waitFor(() => {
      const row = screen.getByRole("button", { name });
      expect(row.getAttribute("aria-current")).toBe("true");
      expect(row.querySelector(".psl-notification-dot.is-read")).toBeTruthy();
    });
  }

  it("pages through every unread notification with Load more, and reads ones from a later page (#641)", async () => {
    const server = unreadNotificationServer(26);
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await screen.findByRole("button", { name: /\bSeason 25\b/ });
    expect(screen.queryByRole("button", { name: /\bSeason 26\b/ })).toBeNull();

    // Reading one first shifts the server's unread list; the next page must still bring in the 26th.
    await user.click(screen.getByRole("button", { name: /\bSeason 1\b/ }));
    await expectPickedAndRead(/\bSeason 1\b/);
    await user.click(screen.getByRole("button", { name: "Load more" }));

    const later = await screen.findByRole("button", { name: /\bSeason 26\b/ });
    // The 25 unread ones, and the picked one.
    expect(screen.getAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(26);
    // The last page has no more, so no Load more.
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    // One from the later page reads like any other, and the one picked before leaves.
    await user.click(later);
    await expectPickedAndRead(/\bSeason 26\b/);
    expect(screen.queryByRole("button", { name: /\bSeason 1\b/ })).toBeNull();
    expect(
      within(screen.getByRole("article")).getByRole("heading", { name: "Season 26 – Season complete" })
    ).toBeTruthy();
    expect(server.unread).toHaveLength(24);
  });

  it("keeps Load more off while a read is in flight, so the next page starts in the right place (#641)", async () => {
    const server = unreadNotificationServer(26);
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await screen.findByRole("button", { name: /\bSeason 25\b/ });

    // The server takes the read at once, but its reply is held: the list still shows the row.
    server.holdReads = true;
    await user.click(screen.getByRole("button", { name: /\bSeason 1\b/ }));
    await waitFor(() => {
      expect(server.unread).toHaveLength(25);
    });
    const loadMore = screen.getByRole("button", { name: "Load more" }) as HTMLButtonElement;
    expect(loadMore.disabled).toBe(true);
    await user.click(loadMore);
    expect(server.pageOffsets).toEqual([0]);

    server.release();
    await expectPickedAndRead(/\bSeason 1\b/);
    await user.click(screen.getByRole("button", { name: "Load more" }));

    expect(await screen.findAllByRole("button", { name: /\bSeason 26\b/ })).toHaveLength(1);
    // The 25 unread ones, and the picked one.
    expect(screen.getAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(26);
    expect(server.pageOffsets).toEqual([0, 24]);
  });

  it("keeps rows from starting a read while Load more is in flight (#641)", async () => {
    const server = unreadNotificationServer(26);
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await screen.findByRole("button", { name: /\bSeason 25\b/ });

    server.holdPages = true;
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => {
      expect(server.pageOffsets).toEqual([0, 25]);
    });
    const first = screen.getByRole("button", { name: /\bSeason 1\b/ }) as HTMLButtonElement;
    expect(first.disabled).toBe(true);
    await user.click(first);
    expect(server.unread).toHaveLength(26);

    server.release();
    await screen.findByRole("button", { name: /\bSeason 26\b/ });
    await user.click(screen.getByRole("button", { name: /\bSeason 1\b/ }));
    await expectPickedAndRead(/\bSeason 1\b/);
    // Every unread notification is listed once; none is left behind. The picked one stays drawn.
    expect(server.unread).toHaveLength(25);
    expect(screen.getAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(26);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("drops a Load more page from before Notifications was reopened (#641)", async () => {
    const server = unreadNotificationServer(51);
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await screen.findByRole("button", { name: /\bSeason 25\b/ });
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByRole("button", { name: /\bSeason 50\b/ });

    // The page after 50 is held while Notifications is reopened.
    server.holdPages = true;
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => {
      expect(server.pageOffsets).toEqual([0, 25, 50]);
    });
    server.holdPages = false;
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /\bSeason 26\b/ })).toBeNull();
    });
    await screen.findByRole("button", { name: /\bSeason 25\b/ });

    // The old page lands first; the fresh list keeps Load more and pages on through 26-51, each once.
    server.release();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await screen.findByRole("button", { name: /\bSeason 50\b/ });
    expect(screen.queryByRole("button", { name: /\bSeason 51\b/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findAllByRole("button", { name: /\bSeason 51\b/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(51);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(server.pageOffsets).toEqual([0, 25, 50, 0, 25, 50]);
  });

  it("says older notifications are left to load once every listed one is read (#641)", async () => {
    // One to a page keeps this short; the panel goes only by has_more.
    const server = unreadNotificationServer(2, 1);
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /\bSeason 1\b/ }));

    expect(await screen.findByText("No unread messages here. Load more to see older ones.")).toBeTruthy();
    expect(screen.queryByText("No unread messages.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await user.click(await screen.findByRole("button", { name: /\bSeason 2\b/ }));

    expect(await screen.findByText("No unread messages.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("reads an invite answered while a page loads once that page lands (#641)", async () => {
    const server = unreadNotificationServer(26);
    server.unread[0] = {
      ...server.unread[0],
      type: "season_invite",
      resource_type: "season_invite",
      resource_id: "invite-1",
      invite_actionable: true
    };
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /\bSeason 1\b/ }));
    const detail = screen.getByRole("article");
    await within(detail).findByRole("button", { name: "Accept invite" });

    // The invite is answered while the next page is held: its read waits for that page, then goes.
    server.holdPages = true;
    await user.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => {
      expect(server.pageOffsets).toEqual([0, 25]);
    });
    await user.click(within(detail).getByRole("button", { name: "Accept invite" }));
    await confirmStep(user, "Accept invite");
    await waitFor(() => {
      expect(server.fetch).toHaveBeenCalledWith(
        "/api/v1/seasons/invites/invite-1/accept",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(server.unread).toHaveLength(26);

    server.release();
    expect(await screen.findByText("Invite accepted.")).toBeTruthy();
    await expectPickedAndRead(/\bSeason 1\b/);
    expect(server.unread.map((item) => item.id)).not.toContain("notification-1");
    // The 25 unread ones, and the picked one.
    expect(screen.getAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(26);
  });

  it("keeps a notification read across a reopen out of the new list (#641)", async () => {
    const server = unreadNotificationServer(26);
    globalThis.fetch = server.fetch as unknown as typeof fetch;
    // The tab's count, from the server's unread list as it is when asked.
    vi.mocked(loadProfileUnreadBadge).mockImplementation(async () =>
      unreadBadgeCount(server.unread.slice(0, 25), server.unread.length > 25)
    );
    onTestFinished(() => {
      vi.mocked(loadProfileUnreadBadge).mockReset().mockResolvedValue("");
    });
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await screen.findByRole("button", { name: /\bSeason 25\b/ });

    // The read reaches the server only after the reopen's first page was worked out, so that page still lists
    // it; the read's reply lands first and the page last.
    server.delayReads = true;
    await user.click(screen.getByRole("button", { name: /\bSeason 1\b/ }));
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    server.holdPages = true;
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await waitFor(() => {
      expect(server.pageOffsets).toEqual([0, 0]);
    });
    server.delayReads = false;
    server.holdPages = false;
    server.release();
    expect(await screen.findByText("Notification marked as read.")).toBeTruthy();
    expect(server.unread).toHaveLength(25);
    server.release();

    await screen.findByRole("button", { name: /\bSeason 25\b/ });
    // Only the picked row shows it, once: the new list goes without it.
    await expectPickedAndRead(/\bSeason 1\b/);
    expect(screen.getAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(25);
    await user.click(screen.getByRole("button", { name: "Load more" }));
    expect(await screen.findAllByRole("button", { name: /\bSeason 26\b/ })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: /\bSeason \d+\b/ })).toHaveLength(26);
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(server.pageOffsets).toEqual([0, 0, 24]);
    // The count the read refreshed, 25 left, not the held page's from before the read (#707).
    expect(screen.getByRole("tab", { name: "Notifications 25 unread notifications" })).toBeTruthy();
  });

  it("keeps an unanswered invite listed after Dashboard and back, and a failed answer keeps it unread (#630)", async () => {
    let inviteRead = false;
    let failAccept = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }
      if (url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" && method === "GET") {
        // The server lists the invite only while it is unread.
        return jsonResponse({
          items: inviteRead ? [] : [seasonInviteNotificationResponse()],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      if (url === "/api/v1/seasons/notifications/notification-1/read" && method === "POST") {
        inviteRead = true;
        return jsonResponse({ notification: seasonInviteNotificationResponse("read") });
      }
      if (url === "/api/v1/seasons/invites/invite-1/accept" && method === "POST") {
        if (failAccept) {
          failAccept = false;
          return jsonResponse(
            { error: { code: "invite_unavailable", message: "This invite could not be accepted right now." } },
            { status: 409 }
          );
        }
        return jsonResponse(inviteEnvelope("accepted"));
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const readCalls = () =>
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/seasons/notifications/notification-1/read")
        .length;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
    expect(await screen.findByRole("button", { name: "Accept invite" })).toBeTruthy();

    // Dashboard and back reloads the unread list: the invite is still there to answer.
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
    await user.click(await screen.findByRole("button", { name: "Accept invite" }));

    // A failed answer keeps the invite unread and listed, with its error.
    await confirmStep(user, "Accept invite");
    const errorDialog = await findStepDialog("Accept invite");
    expect(await within(errorDialog).findByText("This invite could not be accepted right now.")).toBeTruthy();
    await user.click(within(errorDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: /You're invited to Friday Sealed/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Accept invite" })).toBeTruthy();
    expect(readCalls()).toBe(0);

    await user.click(screen.getByRole("button", { name: "Accept invite" }));
    await confirmStep(user, "Accept invite");
    expect(await screen.findByText("Invite accepted.")).toBeTruthy();
    expect(await screen.findByText("No unread messages.")).toBeTruthy();
    expect(readCalls()).toBe(1);
  });

  it.each([
    ["accept", "Accept invite", "accepted", "Invite accepted."],
    ["decline", "Decline invite", "declined", "Invite declined."]
  ] as const)(
    "never offers an invite answered with %s again when its read failed, and retries the read on reselect (#630)",
    async (action, label, inviteStatus, answeredMessage) => {
      let failRead = true;
      const answerUrl = `/api/v1/seasons/invites/invite-1/${action}`;
      const readUrl = "/api/v1/seasons/notifications/notification-1/read";
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";

        if (url === "/api/v1/auth/me" && method === "GET") {
          return verifiedUserResponse();
        }
        if (url === "/api/v1/profile/me" && method === "GET") {
          return profileResponse();
        }
        if (url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" && method === "GET") {
          return jsonResponse({
            items: [seasonInviteNotificationResponse()],
            pagination: { limit: 25, offset: 0, has_more: false }
          });
        }
        if (url === readUrl && method === "POST") {
          if (failRead) {
            failRead = false;
            return jsonResponse({ detail: "Internal read trace" }, { status: 500 });
          }
          return jsonResponse({ notification: seasonInviteNotificationResponse("read") });
        }
        if (url === answerUrl && method === "POST") {
          return jsonResponse(inviteEnvelope(inviteStatus));
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const callsTo = (path: string) => fetchMock.mock.calls.filter(([input]) => String(input) === path).length;
      const user = userEvent.setup();

      renderProfileShell();
      await screen.findByRole("heading", { name: "planeswalker" });
      await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
      await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
      await user.click(await screen.findByRole("button", { name: label }));
      await confirmStep(user, label);

      // The answer stands; only its read failed, so the row stays listed.
      expect(await screen.findByText(answeredMessage)).toBeTruthy();
      expect(callsTo(readUrl)).toBe(1);

      // Reselected, it is answered: no answer buttons, and opening it retries the read.
      await user.click(screen.getByRole("button", { name: /You're invited to Friday Sealed/ }));
      expect(await screen.findByText("No unread messages.")).toBeTruthy();
      expect(callsTo(readUrl)).toBe(2);
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
      expect(callsTo(answerUrl)).toBe(1);
    }
  );

  it.each([
    ["accept", "Unread", "All", "Accept invite", "accepted", "Invite accepted."],
    ["decline", "Unread", "All", "Decline invite", "declined", "Invite declined."],
    ["accept", "All", "Unread", "Accept invite", "accepted", "Invite accepted."],
    ["decline", "All", "Unread", "Decline invite", "declined", "Invite declined."]
  ] as const)(
    "keeps an invite answered with %s closed when, from %s, a %s page from before the answer lands after it (#630, #707)",
    async (action, fromView, toView, label, inviteStatus, answeredMessage) => {
      let failRead = true;
      // The page the player switches to is worked out at once, from before the answer, and answered when the test says.
      let holdLists = false;
      const heldLists: Array<() => void> = [];
      const answerUrl = `/api/v1/seasons/invites/invite-1/${action}`;
      const readUrl = "/api/v1/seasons/notifications/notification-1/read";
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";

        if (url === "/api/v1/auth/me" && method === "GET") {
          return verifiedUserResponse();
        }
        if (url === "/api/v1/profile/me" && method === "GET") {
          return profileResponse();
        }
        if (/^\/api\/v1\/seasons\/notifications\?status=(unread|all)&limit=25&offset=0$/.test(url) && method === "GET") {
          const reply = jsonResponse({
            items: [seasonInviteNotificationResponse()],
            pagination: { limit: 25, offset: 0, has_more: false }
          });
          return holdLists ? new Promise<Response>((resolve) => heldLists.push(() => resolve(reply))) : reply;
        }
        if (url === readUrl && method === "POST") {
          if (failRead) {
            failRead = false;
            return jsonResponse({ detail: "Internal read trace" }, { status: 500 });
          }
          return jsonResponse({ notification: seasonInviteNotificationResponse("read") });
        }
        if (url === answerUrl && method === "POST") {
          return jsonResponse(inviteEnvelope(inviteStatus));
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const callsTo = (path: string) => fetchMock.mock.calls.filter(([input]) => String(input) === path).length;
      const view = (name: string) =>
        within(screen.getByRole("group", { name: "Messages shown" })).getByRole("button", { name: new RegExp(`^${name}`) });
      const user = userEvent.setup();

      renderProfileShell();
      await screen.findByRole("heading", { name: "planeswalker" });
      await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
      await screen.findByRole("button", { name: /You're invited to Friday Sealed/ });
      if (fromView === "All") {
        await user.click(view("All"));
        await waitFor(() => expect(callsTo("/api/v1/seasons/notifications?status=all&limit=25&offset=0")).toBe(1));
      }
      await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
      holdLists = true;
      await user.click(view(toView));
      await waitFor(() => expect(heldLists).toHaveLength(1));

      // Answered while that page is out; the read fails, so the answer stands and the read is left to retry.
      await user.click(screen.getByRole("button", { name: label }));
      await confirmStep(user, label);
      expect(await screen.findByText(answeredMessage)).toBeTruthy();
      expect(callsTo(readUrl)).toBe(1);
      await act(async () => heldLists.shift()?.());

      // Reselected from the page that landed, it is answered: opening it retries the read, never the answer.
      await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
      await waitFor(() => expect(callsTo(readUrl)).toBe(2));
      expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
      expect(callsTo(answerUrl)).toBe(1);
    }
  );

  it("opens the season page with the rules pop-up from a season rules notification", async () => {
    const rulesNotification = (status: string) => ({
      ...seasonInviteNotificationResponse(status),
      type: "season_rules_updated",
      title: "Season rules updated",
      body: "Commander updated the rules for Friday Sealed.",
      resource_type: "season",
      resource_id: "season-1",
      invite_actionable: null,
      metadata: { season_name: "Friday Sealed", updated_by_display_name: "Commander" }
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }
      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return jsonResponse({
          items: [rulesNotification("unread")],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      if (url === "/api/v1/seasons/notifications/notification-1/read" && method === "POST") {
        return jsonResponse({ notification: rulesNotification("read") });
      }
      // The season page this opens loads its own data; this test only follows the link.
      return jsonResponse({ detail: "Not found" }, { status: 404 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const paths: string[] = [];

    render(
      <MemoryDataRouter initialEntries={["/profile"]}>
        <PathRecorder onPathChange={(path) => paths.push(path)} />
        <AppRoutes />
      </MemoryDataRouter>
    );

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    const message = await screen.findByRole("button", { name: /Commander updated the rules/ });

    await user.click(message);

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/seasons/season-1?rules=open");
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/notifications/notification-1/read",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("shows each notification type with its own heading, sender, message and action", async () => {
    // Every kind of notification reads as itself, never as a season invite (#272).
    const notice = (id: string, fields: Record<string, unknown>) => ({
      id,
      season_id: "season-1",
      actor_user_id: "user-2",
      type: "system",
      status: "unread",
      title: "Notice",
      body: null,
      resource_type: null,
      resource_id: null,
      invite_actionable: null,
      season_name: "Friday Sealed",
      actor_name: "Commander",
      metadata: {},
      read_at: null,
      archived_at: null,
      created_at: "2026-06-25T12:00:00Z",
      ...fields
    });
    const onMatch = { resource_type: "season_match", resource_id: "match-1" };
    const onBracket = { resource_type: "season_playoff_bracket", resource_id: "bracket-1" };
    const openMatch = { label: "Open match", href: "/seasons/season-1/matches/match-1" };
    const viewSeason = { label: "View season", href: "/seasons/season-1" };
    const openWeeklyAdd = { label: "Open Weekly Add", href: "/seasons/season-1" };
    const cases = [
      {
        item: notice("time", {
          ...onMatch,
          type: "match_time_updated",
          title: "Agreed match time updated",
          actor_name: "PSL Test Member 08",
          metadata: { agreed_match_date: "2026-12-02" },
          body: "Your Week 1 match vs PSL Test Member 08 is now set for Wed, Dec 2, 9:00 PM EST."
        }),
        heading: "Friday Sealed – Match time",
        phrase: "PSL Test Member 08 set a match time",
        sender: "PSL Test Member 08",
        action: openMatch
      },
      {
        item: notice("result", {
          ...onMatch,
          type: "match_result",
          title: "Match result confirmed",
          body: "The result of your Week 1 match vs Bea is confirmed: Bea won 2-1."
        }),
        // A kind with several events names its own (#707).
        heading: "Friday Sealed – Match result confirmed",
        phrase: "Commander confirmed a result",
        sender: "Commander",
        action: openMatch
      },
      {
        item: notice("dispute", {
          ...onMatch,
          type: "match_dispute",
          body: "The results reported for your Week 1 match vs Bea disagree and need review."
        }),
        heading: "Friday Sealed – Result disputed",
        phrase: "Commander disputed a result",
        sender: "Commander",
        action: openMatch
      },
      {
        item: notice("entered", {
          ...onMatch,
          type: "match_result_entered",
          title: "Match result entered",
          body: "Bea entered the result of your Week 1 match vs Bea: Bea won 2-1. Confirm or dispute it by Mon, Jun 8, 12:00 AM EDT."
        }),
        heading: "Friday Sealed – Match result entered",
        phrase: "Commander entered a result",
        sender: "Commander",
        action: openMatch
      },
      {
        item: notice("reset", {
          ...onMatch,
          type: "match_result_reset",
          body: "The result of your Week 1 match vs Bea was reset. It can be reported again."
        }),
        heading: "Friday Sealed – Result reset",
        phrase: "Commander reset a result",
        sender: "Commander",
        action: openMatch
      },
      {
        item: notice("cancel", {
          ...onMatch,
          type: "match_cancelled",
          body: "Your Week 1 match vs Bea was cancelled."
        }),
        heading: "Friday Sealed – Match cancelled",
        phrase: "Commander cancelled a match",
        sender: "Commander",
        action: openMatch
      },
      {
        item: notice("playoffs", {
          ...onBracket,
          type: "playoffs",
          title: "Playoff bracket generated",
          body: "A playoff bracket was generated for Friday Sealed."
        }),
        heading: "Friday Sealed – Playoff bracket generated",
        phrase: "Commander generated the playoff bracket",
        sender: "Commander",
        action: { label: "View bracket", href: "/seasons/season-1/playoffs/bracket-1" }
      },
      {
        item: notice("finalized", {
          ...onBracket,
          type: "season_finalized",
          body: "The playoffs for Friday Sealed were finalized."
        }),
        heading: "Friday Sealed – Season complete",
        phrase: "Commander finalized the season",
        sender: "Commander",
        action: viewSeason
      },
      {
        item: notice("settings", {
          type: "season_settings_updated",
          resource_type: "season",
          resource_id: "season-1",
          body: "Season packs changed from 15 to 16."
        }),
        heading: "Friday Sealed – Season settings",
        phrase: "Commander changed the pack totals",
        sender: "Commander",
        action: viewSeason
      },
      {
        // Both kinds of the one type (#871); in its own window the link opens that week.
        item: notice("reopened", {
          type: "weekly_add_reopened",
          title: "Weekly Add reopened",
          resource_type: "season",
          resource_id: "season-1",
          metadata: { week_number: 2 },
          body: "Your Week 1 Weekly Add is open again, until the commissioner closes it."
        }),
        heading: "Friday Sealed – Weekly Add reopened",
        phrase: "Commander reopened your Weekly Add",
        sender: "Commander",
        action: openWeeklyAdd
      },
      {
        item: notice("closed", {
          type: "weekly_add_reopened",
          title: "Weekly Add closed",
          resource_type: "season",
          resource_id: "season-1",
          metadata: { week_number: 2 },
          body: "Your Week 1 Weekly Add is closed again. The cards you saved stay in your Season Pool."
        }),
        heading: "Friday Sealed – Weekly Add closed",
        phrase: "Commander closed your Weekly Add",
        sender: "Commander",
        action: openWeeklyAdd
      },
      {
        item: notice("declined", {
          type: "invite_declined",
          resource_type: "season_invite",
          resource_id: "invite-2",
          body: "Bea declined the invite."
        }),
        heading: "Friday Sealed – Invite declined",
        phrase: "Commander declined an invite",
        sender: "Commander",
        action: null
      },
      {
        // An app-wide notice no one sent.
        item: notice("system", {
          season_id: null,
          season_name: null,
          actor_user_id: null,
          actor_name: null,
          body: "Welcome to the league."
        }),
        heading: "PSL",
        phrase: "Notice",
        sender: "PSL",
        action: null
      }
    ];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }
      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return jsonResponse({
          items: cases.map(({ item }) => item),
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      const read = cases.find(
        ({ item }) => url === `/api/v1/seasons/notifications/${item.id}/read` && method === "POST"
      );
      if (read) {
        // The read reply names no season or sender: the panel keeps the list's.
        return jsonResponse({
          notification: { ...read.item, status: "read", season_name: null, actor_name: null }
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    for (const { item, heading, phrase, sender, action } of cases) {
      // The list leads with who did what (#697); the detail keeps its heading and sender.
      const message = await screen.findByRole("button", { name: new RegExp(`^Unread ${phrase} `) });

      await user.click(message);

      await waitFor(() => {
        expect(screen.queryByRole("button", { name: new RegExp(`^Unread ${phrase} `) })).toBeNull();
      });
      const detail = screen.getByRole("article");
      expect(within(detail).getByRole("heading", { name: heading })).toBeTruthy();
      expect(within(detail).getByText(`From ${sender}`)).toBeTruthy();
      expect(within(detail).getByText(String(item.body))).toBeTruthy();
      expect(within(detail).queryByText(/invited to accept or decline/)).toBeNull();
      expect(within(detail).queryByText(/Unknown sender/)).toBeNull();
      expect(within(detail).queryByRole("button", { name: "Accept invite" })).toBeNull();
      expect(within(detail).queryByRole("button", { name: "Decline invite" })).toBeNull();
      if (action) {
        expect(within(detail).getByRole("link", { name: action.label }).getAttribute("href")).toBe(
          action.href
        );
      } else {
        expect(within(detail).queryByRole("link")).toBeNull();
      }
    }
  });

  it.each([
    { blocked: false, name: "opens the reopened week in the Weekly Add's own window" },
    { blocked: true, name: "goes to the season page when the browser blocks that window" }
  ])("$name from its notification (#871)", async ({ blocked }) => {
    const open = vi.spyOn(window, "open").mockReturnValue(blocked ? null : ({ focus: vi.fn() } as unknown as Window));
    const item = {
      id: "notification-1",
      season_id: "season-1",
      actor_user_id: "user-2",
      type: "weekly_add_reopened",
      status: "read",
      title: "Weekly Add reopened",
      body: "Your Week 1 Weekly Add is open again, until the commissioner closes it.",
      resource_type: "season",
      resource_id: "season-1",
      invite_actionable: null,
      season_name: "Friday Sealed",
      actor_name: "Commander",
      metadata: { week_number: 2 },
      read_at: null,
      archived_at: null,
      created_at: "2026-06-25T12:00:00Z"
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/v1/auth/me") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me") {
        return profileResponse();
      }
      if (url.startsWith("/api/v1/seasons/notifications")) {
        return jsonResponse({ items: [item], pagination: { limit: 25, offset: 0, has_more: false } });
      }
      return jsonResponse({}, { status: 404 });
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /Commander reopened your Weekly Add/ }));
    await user.click(screen.getByRole("link", { name: "Open Weekly Add" }));

    expect(open).toHaveBeenCalledWith(
      "/window/seasons/season-1/weekly-add?week=2",
      "psl-weekly-add",
      expect.stringContaining("popup")
    );
    if (blocked) {
      await waitFor(() => expect(screen.queryByRole("link", { name: "Open Weekly Add" })).toBeNull());
    } else {
      expect(screen.getByRole("link", { name: "Open Weekly Add" })).toBeTruthy();
    }
  });

  it("shows declined invite state after declining from the profile notification detail", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return jsonResponse({
          items: [seasonInviteNotificationResponse()],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }

      if (url === "/api/v1/seasons/notifications/notification-1/read" && method === "POST") {
        return jsonResponse({ notification: seasonInviteNotificationResponse("read") });
      }

      if (url === "/api/v1/seasons/invites/invite-1/decline" && method === "POST") {
        return jsonResponse(inviteEnvelope("declined"));
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));

    await user.click(screen.getByRole("button", { name: "Decline invite" }));
    const declineDialog = await findStepDialog("Decline invite");
    expect(within(declineDialog).getByRole("button", { name: "Decline invite" }).className).toContain("is-danger");
    await confirmStep(user, "Decline invite");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/invites/invite-1/decline",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect((await screen.findByText("Invite declined.")).closest(".psl-toast-notification")).toBeTruthy();
    // Declining answers it too: it is marked read and leaves the unread list (#630).
    expect(await screen.findByText("No unread messages.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/notifications/notification-1/read",
      expect.objectContaining({ method: "POST" })
    );
    expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
  });

  it("shows a closed invite without answer buttons in the profile notification detail", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse();
      }

      if (
        url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" &&
        method === "GET"
      ) {
        return jsonResponse({
          items: [seasonInviteNotificationResponse("unread", false)],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }

      if (url === "/api/v1/seasons/notifications/notification-1/read" && method === "POST") {
        return jsonResponse({ notification: seasonInviteNotificationResponse("read", null) });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
    await screen.findByText("No unread messages.");

    expect(screen.getByText("This invite is no longer available.")).toBeTruthy();
    expect(
      screen.queryByText("You have been invited to accept or decline this season invite.")
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Accept invite" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Decline invite" })).toBeNull();
  });

  it("uses the league-stat card presentation for the upcoming season info panel", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({
          currentSeason: {
            state: "upcoming",
            season_id: "season-2",
            season_name: "League Season Beta",
            allowed_set: { id: "set-2", code: "pio", name: "Pioneer Masters" },
            allowed_set_display: "Pioneer Masters (PIO)",
            start_date: "2026-07-10",
            deck_size: 60,
            participant_limit: 16,
            current_record: null,
            current_standing: null,
            current_win_rate: null,
            packs_remaining: null,
            opponent: null,
            message: null
          }
        });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;

    renderProfileShell("/profile");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    // The Dashboard header's chip names the season the player waits for; the Season tab shows it (#707).
    expect(screen.getByText("League Season Beta · Upcoming").className).toBe("psl-season-stage is-upcoming");
    fireEvent.click(screen.getByRole("tab", { name: "Season" }));
    const upcoming = await screen.findByRole("region", { name: "Upcoming season" });
    expect(within(upcoming).getByText("League Season Beta · Pioneer Masters (PIO)")).toBeTruthy();
    // A nearby date, as the mockup's "Sat, Feb 27": the year shows only outside this one.
    expect(within(upcoming).getByText("Start date").nextElementSibling?.textContent).toMatch(/^Fri, Jul 10(, 2026)?$/);
    expect(within(upcoming).getByText("Deck size").nextElementSibling?.textContent).toBe("60");
    expect(within(upcoming).getByText("Player limit").nextElementSibling?.textContent).toBe("16");
    expect(upcoming.querySelector("dl.psl-stat-strip")).toBeTruthy();
    expect(screen.queryByText("Pack Limit")).toBeNull();
    expect(screen.queryByText("15")).toBeNull();
  });

  it("shows a bye week under This week", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }

      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({
          currentSeason: {
            state: "current",
            season_id: "season-1",
            season_name: "League Season Alpha",
            opponent: null,
            has_bye: true,
            season_progress: {
              matches: [],
              current_streak_result: null,
              current_streak: 0,
              trend: [],
              record: {
                matches_played: 0,
                match_wins: 0,
                match_losses: 0,
                game_wins: 0,
                game_losses: 0,
                match_win_rate: null,
                game_win_rate: null,
                last_played_at: null
              },
              current_deck: null,
              pool_progress: null
            }
          }
        });
      }

      if (url.startsWith("/api/v1/profile/me/seasons/") && method === "GET") {
        return jsonResponse({ error: { code: "profile_season_not_found", message: "Season not found." } }, { status: 404 });
      }

      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    // The Dashboard's summary row says so, and so does the Season tab's This week (#707).
    expect((await screen.findByText("Bye this week")).closest(".psl-profile-summary-row")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Season" }));
    expect((await screen.findByText("This week")).nextElementSibling?.textContent).toBe("Bye this week");
  });

  it("shows the game record next to the record, then this season's progress", async () => {
    mockSeasonProgressProfile([seasonTrendPoint("Week 1", false, 1)]);

    renderProfileShell("/profile?tab=season");

    const gameRecord = await screen.findByText("Game record");
    expect(gameRecord.nextElementSibling?.textContent).toBe("5-3");
    expect(gameRecord.parentElement?.previousElementSibling?.querySelector("dt")?.textContent).toBe("Record");
    expect(screen.getByRole("table", { name: "Season matches" })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Week 1/ }).getAttribute("href")).toBe(
      "/seasons/season-1/matches/match-1"
    );
    expect(screen.getByText("Season streak").nextElementSibling?.textContent).toBe("W3");
    // Regular season only: every tile counts the same matches, so there is nothing to label.
    expect(screen.queryByText(SCOPE_NOTE)).toBeNull();
  });

  // The tiles count the playoffs with the regular season (D-131), so no scope needs a label.
  it("shows no scope note once the playoffs start", async () => {
    mockSeasonProgressProfile([
      seasonTrendPoint("Week 1", false, 1),
      seasonTrendPoint("Semifinal", true, 2)
    ]);

    renderProfileShell("/profile?tab=season");

    const gameRecord = await screen.findByText("Game record");
    expect(screen.queryByText(SCOPE_NOTE)).toBeNull();
    expect(gameRecord.nextElementSibling?.textContent).toBe("5-3");
    const record = gameRecord.parentElement?.previousElementSibling;
    expect(record?.querySelector("dt")?.textContent).toBe("Record");
    expect(record?.querySelector("dd")?.textContent).toBe("2-1");
  });

  it("keeps role-specific portal links out of the demo top navbar", async () => {
    globalThis.fetch = createProfileRouteFetch({
      authDisplayName: "Admin",
      authPermissions: ["role_management.read", "season_settings.write"]
    }) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    expect(screen.queryByRole("link", { name: "Admin portal" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Commissioner portal" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Scryfall sync" })).toBeNull();
  });

  it("keeps the navbar pinned and the avatar menu styling in the live app theme", async () => {
    globalThis.fetch = createProfileRouteFetch() as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    expect(document.documentElement.getAttribute("data-psl-theme")).toBe("dark");
    expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();
  });

  it("keeps core destinations visible and marks the active route", async () => {
    globalThis.fetch = createProfileRouteFetch() as unknown as typeof fetch;

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    const primaryNavigation = screen.getByRole("navigation", { name: "Primary destinations" });
    expect(within(primaryNavigation).getByRole("link", { name: "Go to Home" })).toBeTruthy();
    expect(within(primaryNavigation).getByRole("link", { name: "Go to Profile" }).getAttribute("aria-current")).toBe("page");
    expect(within(primaryNavigation).getByRole("link", { name: "Go to Vault / Deck Builder" })).toBeTruthy();
    // The current page shows on screen too: the mockups' gold underline, keyed to aria-current (#684).
    expect(cssRule('.psl-navbar .navbar-start .navbar-item[aria-current="page"]')).toContain(
      "border-bottom-color: var(--accent-gold);\n  color: var(--accent-gold-hover);"
    );
    expect(cssRule(".psl-navbar .navbar-start .navbar-item")).toContain("border-bottom: 3px solid transparent;");
    // The light navbar is a mid tone where the golds fall under 3:1, so there it underlines in the dark text color.
    expect(cssRule(':root[data-psl-theme="light"] .psl-navbar .navbar-start .navbar-item[aria-current="page"]')).toContain(
      "border-bottom-color: currentColor;\n  color: var(--text-primary);"
    );
    // Profile's one h1 is the navbar's page title; the player's name is the sidebar's h2 (#684).
    expect(headingProblems()).toEqual([]);
    expect(screen.getByRole("heading", { level: 2, name: "planeswalker" })).toBeTruthy();
  });

  // The router matches any case and a trailing slash, so the navbar's page title and current link do too (#684).
  it.each([
    ["/home/", "Go to Home", "Progressive Sealed League", null],
    ["/HOME", "Go to Home", "Progressive Sealed League", null],
    ["/profile/", "Go to Profile", "Profile", "planeswalker"]
  ])("keeps the navbar's page title and current link at %s", async (path, currentLink, title, pageHeading) => {
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("/api/v1/seasons/notifications?")
        ? jsonResponse({ items: [], pagination: { limit: 25, offset: 0, has_more: false } })
        : baseFetch(input, init)
    ) as unknown as typeof fetch;

    render(
      <MemoryDataRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryDataRouter>
    );

    expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    if (pageHeading) {
      expect(await screen.findByRole("heading", { level: 2, name: pageHeading })).toBeTruthy();
    }
    expect(headingProblems()).toEqual([]);
    const primaryNavigation = screen.getByRole("navigation", { name: "Primary destinations" });
    // The active style is keyed to aria-current="page".
    expect(
      within(primaryNavigation)
        .getAllByRole("link")
        .filter((link) => link.getAttribute("aria-current") === "page")
        .map((link) => link.getAttribute("aria-label"))
    ).toEqual([currentLink]);
  });

  // Contrast and touch targets (#684): jsdom applies no CSS, so these read the app.css rules.
  it("gives the unread badge and every Home tile's text AA contrast, and checkboxes and small icon buttons room to tap", () => {
    // #1a120b on #f0cf8a is 12.3:1, the home mockup's gold count (#791); the badge is the same in both themes.
    const badge = document.createElement("span");
    badge.className = "psl-home-badge";
    expect(browserCascadedValue(badge, ["background", "background-color"])).toBe("#f0cf8a");
    expect(browserCascadedValue(badge, "color")).toBe("#1a120b");
    // The tiles' muted copy on the home mockup's tints: where the copy starts, 6.3:1 or more dark and 5:1 light (#791).
    expect(cssRule(".psl-home-tile-copy")).toContain("color: var(--text-secondary);");
    expect(cssRule(".psl-home-tile")).toContain("linear-gradient(135deg, var(--psl-home-tile-tint), var(--psl-panel-bg) 70%)");
    // The season band stays dark in the light theme, where the light theme's dark text was 1.85:1 or less on it.
    expect(cssRule(':root[data-psl-theme="light"] .psl-home-band')).toContain(
      "--text-primary: #f4e6c8;\n  --text-secondary: #bfa77a;\n  --accent-gold: #c9a35f;\n  --accent-gold-hover: #dfbd79;"
    );
    // Its eyebrow is the mockup's gold, 6.4:1 on the blue glow's peak, the same in both themes (#791).
    expect(cssRule(".psl-home-band-eyebrow")).toContain("color: var(--accent-gold);");
    expect(cssRule('input[type="checkbox"]')).toContain("min-inline-size: 1.5rem;\n  min-block-size: 1.5rem;");
    // A checkbox's label in a list is its 36px target; the menus holding them scroll past 18rem.
    expect(cssRule(".psl-filter-option,\n.psl-deck-library-columns-menu .checkbox")).toContain(
      "min-block-size: var(--control-size);"
    );
    expect(cssRule(".psl-filter-option")).not.toContain("min-height");
    expect(cssRule(".psl-filter-dropdown-menu")).toContain("max-height: 18rem;\n  padding: 0.5rem;\n  overflow: auto;");
    expect(cssRule(".psl-deck-library-columns-menu")).toContain("max-height: 18rem;\n  overflow: auto;");
    // A row checkbox with no label text gets a 36px label around its 24px box; its cell drops its vertical padding.
    expect(cssRule(".psl-row-checkbox")).toContain(
      "min-inline-size: var(--control-size);\n  min-block-size: var(--control-size);"
    );
    // The icon-only role delete looks off when disabled, without write access (#720); a role chip's remove is a whole
    // chip, the shared button disabled look (#712).
    expect(cssRule(".psl-admin-role-delete:disabled")).toContain("color: var(--text-disabled);\n  cursor: not-allowed;");
    // A role's delete and the grid's boxes reach 24px (#712).
    expect(cssRule(".psl-admin-role-delete")).toContain("min-inline-size: 1.5rem;\n  min-block-size: 1.5rem;");
    expect(cssRule(".psl-admin-grid-target")).toContain("min-inline-size: 1.5rem;\n  min-block-size: 1.5rem;");
    expect(cssRule("td:has(> .psl-row-checkbox)")).toContain("padding-block: 0;");
    // The filter menus' Clear button and the set group's expand button are 36px too.
    expect(cssRule(".button.psl-filter-clear-option")).toContain("min-height: var(--control-size);");
    expect(cssRule(".button.psl-set-filter-expand")).toContain("width: var(--control-size);\n  height: var(--control-size);");
    expect(cssRule(".psl-set-filter-group-header")).toContain("grid-template-columns: minmax(0, 1fr) var(--control-size);");
  });

  it("opens the user menu without waiting for avatar profile data", async () => {
    let holdProfiles = false;
    const pendingProfile = new Promise<Response>(() => undefined);
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (holdProfiles && String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET") {
        return pendingProfile;
      }

      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    // Only the menu open's own profile load waits.
    holdProfiles = true;
    await user.click(screen.getByRole("button", { name: "Open user menu" }));

    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("closes the user menu when the pointer leaves the menu list", async () => {
    globalThis.fetch = createProfileRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });

    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    const userMenuButton = screen.getByRole("button", { name: "Open user menu" });
    const userMenu = screen.getByRole("menu");

    fireEvent.mouseLeave(userMenuButton);

    expect(screen.getByRole("menu")).toBeTruthy();

    fireEvent.mouseLeave(userMenu);

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("loads the menu's profile again on each open, so a season joined since shows", async () => {
    let menuSeason: Record<string, unknown> = { state: "none", season_id: null, season_name: null };
    let avatarUrl = "/avatars/first.png";
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET"
        ? profileResponse({ avatarUrl, currentSeason: menuSeason })
        : baseFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    const userMenuButton = screen.getByRole("button", { name: "Open user menu" });
    await user.click(userMenuButton);
    await waitFor(() => {
      expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/first.png");
    });
    expect(screen.queryByRole("link", { name: "Season: Friday Sealed" })).toBeNull();

    // The player accepts a season invite and changes their picture, then opens the menu again.
    menuSeason = { state: "current", season_id: "season-2", season_name: "Friday Sealed" };
    avatarUrl = "/avatars/second.png";
    await user.click(userMenuButton);
    await user.click(userMenuButton);

    await waitFor(() => {
      expect(screen.getByRole("link", { name: "Season: Friday Sealed" })).toBeTruthy();
    });
    expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/second.png");
  });

  it("keeps the menu's last loaded profile when a later reload fails", async () => {
    let failProfileLoads = false;
    let profileLoads = 0;
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET") {
        profileLoads += 1;
        return failProfileLoads
          ? jsonResponse({ detail: "Bad Gateway" }, { status: 502 })
          : profileResponse({ avatarUrl: "/avatars/first.png" });
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    const userMenuButton = screen.getByRole("button", { name: "Open user menu" });
    await user.click(userMenuButton);
    await waitFor(() => {
      expect(screen.getByRole("link", { name: "Season: League Season Alpha" })).toBeTruthy();
    });

    // The next open's profile request fails.
    failProfileLoads = true;
    const loadsBeforeReopen = profileLoads;
    await user.click(userMenuButton);
    await user.click(userMenuButton);
    await waitFor(() => expect(profileLoads).toBe(loadsBeforeReopen + 1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByRole("link", { name: "Season: League Season Alpha" })).toBeTruthy();
    expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/first.png");
  });

  it("keeps a signed-out player's late menu profile away from the next player", async () => {
    let profileAnswer: "loaded" | "held" | "failed" = "loaded";
    const heldProfiles: Array<() => void> = [];
    const playerAProfile = () =>
      profileResponse({ avatarUrl: "/avatars/player-a.png" });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/auth/logout" && method === "POST") {
        return new Response(undefined, { status: 204 });
      }
      if (url === "/api/v1/auth/login" && method === "POST") {
        return jsonResponse({
          user: {
            id: "user-2",
            email: "bee@example.test",
            username: "beekeeper",
            display_name: "Bee Keeper",
            email_verified: true,
            disabled: false,
            roles: ["member"],
            permissions: [],
            titles: [],
            timezone: null
          }
        });
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        if (profileAnswer === "held") {
          return new Promise<Response>((resolve) => {
            heldProfiles.push(() => resolve(playerAProfile()));
          });
        }
        return profileAnswer === "failed"
          ? jsonResponse({ detail: "Bad Gateway" }, { status: 502 })
          : playerAProfile();
      }
      // The pages' own requests do not matter here.
      return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    // Player A has a loaded menu profile, opens the menu again (that reload waits) and logs out.
    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Open user menu" }).querySelector("img")?.getAttribute("src")
      ).toBe("/avatars/player-a.png");
    });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    profileAnswer = "held";
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await waitFor(() => expect(heldProfiles).toHaveLength(1));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");

    // Player B signs in without a reload; then A's reload answers and B's first menu load fails.
    const form = await screen.findByRole("form", { name: "Log in" });
    await user.type(within(form).getByLabelText("Username or email"), "beekeeper");
    await user.type(within(form).getByLabelText("Password"), "correct horse battery");
    await user.click(within(form).getByRole("button", { name: "Log in" }));
    const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });
    await act(async () => {
      heldProfiles[0]!();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    profileAnswer = "failed";
    await user.click(userMenuButton);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(userMenuButton.querySelector("img")).toBeNull();
    expect(screen.queryByRole("link", { name: "Season: League Season Alpha" })).toBeNull();
  });

  it("shows the latest menu open's profile when an older open answers last", async () => {
    let holdProfiles = false;
    const heldProfiles: Array<(response: Response) => void> = [];
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (holdProfiles && String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET") {
        return new Promise<Response>((resolve) => {
          heldProfiles.push(resolve);
        });
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    holdProfiles = true;
    const userMenuButton = screen.getByRole("button", { name: "Open user menu" });
    await user.click(userMenuButton);
    await user.click(userMenuButton);
    await user.click(userMenuButton);
    await waitFor(() => expect(heldProfiles).toHaveLength(2));

    // The newer open answers first, with a current season; the older open answers last, with none.
    await act(async () => {
      heldProfiles[1]!(profileResponse({ avatarUrl: "/avatars/new.png" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      expect(screen.getByRole("link", { name: "Season: League Season Alpha" })).toBeTruthy();
    });
    await act(async () => {
      heldProfiles[0]!(
        profileResponse({
          avatarUrl: "/avatars/old.png",
          currentSeason: { state: "none", season_id: null, season_name: null }
        })
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByRole("link", { name: "Season: League Season Alpha" })).toBeTruthy();
    expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/new.png");
  });

  it("sizes the Season tab's state panel title as a section cap, over the page's paragraph style (#699)", async () => {
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET"
        ? profileResponse({
            currentSeason: { state: "not_participating", season_id: null, season_name: null, message: null }
          })
        : baseFetch(input, init)
    ) as unknown as typeof fetch;

    renderProfileShell("/profile?tab=season");
    const seasonStatus = await screen.findByRole("heading", { name: "Current season" });

    expect(screen.getByText("Not participating")).toBeTruthy();
    expect(screen.getByText("No current season details are available.")).toBeTruthy();
    expect(cascadedValue(seasonStatus, "font-size")).toBe("0.9375rem");
    expect(cascadedValue(seasonStatus, "letter-spacing")).toBe("0.04em");
    expect(cascadedValue(seasonStatus, "font-family")).toBe("var(--psl-font-display)");
    expect(cascadedValue(seasonStatus, "color")).toBe("var(--psl-text-strong)");
  });

  it("shows a signed-in player's picture in the menu button without opening the menu", async () => {
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET"
        ? profileResponse({ avatarUrl: "/avatars/first.png" })
        : baseFetch(input, init)
    ) as unknown as typeof fetch;

    renderProfileShell();
    const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });

    await waitFor(() => {
      expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/first.png");
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows the player's initials when their picture fails to load, then a new upload's picture (#683)", async () => {
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({ avatarUrl: "/avatars/missing.png" });
      }
      if (url === "/api/v1/profile/me/avatar" && method === "PUT") {
        return profileResponse({ avatarUrl: "/avatars/new.png" });
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });
    const profilePicture = await waitFor(() => {
      const picture = document.querySelector<HTMLElement>("img.psl-profile-avatar");
      expect(picture?.getAttribute("src")).toBe("/avatars/missing.png");
      expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/missing.png");
      return picture as HTMLElement;
    });

    fireEvent.error(userMenuButton.querySelector("img") as HTMLElement);
    fireEvent.error(profilePicture);

    // The menu button's own initials, and the Profile page's initials picture, never a broken image.
    expect(userMenuButton.querySelector("img")).toBeNull();
    expect(userMenuButton.textContent).toBe("P");
    const initialsPicture = document.querySelector("img.psl-profile-avatar")?.getAttribute("src") ?? "";
    expect(initialsPicture).toMatch(/^data:image\/svg\+xml/);
    expect(decodeURIComponent(initialsPicture)).toContain("PL");

    await user.click(await screen.findByRole("button", { name: "Edit profile" }));
    await user.click(screen.getByRole("button", { name: "Edit Profile Picture" }));
    await user.upload(
      screen.getByLabelText("Profile picture upload"),
      new File(["avatar"], "avatar.png", { type: "image/png" })
    );
    await user.click(screen.getByRole("button", { name: "Upload profile picture" }));
    await confirmStep(user, "Upload picture");

    await waitFor(() => {
      expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/new.png");
    });
    expect(document.querySelector("img.psl-profile-avatar")?.getAttribute("src")).toBe("/avatars/new.png");
  });

  it("updates the menu button at once after a picture upload or removal on the Profile page", async () => {
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      // Profile reloads keep the first picture, so only the upload's own answer can change the button.
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({ avatarUrl: "/api/v1/profile/me/avatar?v=first" });
      }
      if (url === "/api/v1/profile/me/avatar" && method === "PUT") {
        return profileResponse({ avatarUrl: "/api/v1/profile/me/avatar?v=second" });
      }
      if (url === "/api/v1/profile/me/avatar" && method === "DELETE") {
        return profileResponse();
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });
    await waitFor(() => {
      expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe(
        "/api/v1/profile/me/avatar?v=first"
      );
    });

    await user.click(await screen.findByRole("button", { name: "Edit profile" }));
    await user.click(screen.getByRole("button", { name: "Edit Profile Picture" }));
    await user.upload(
      screen.getByLabelText("Profile picture upload"),
      new File(["avatar"], "avatar.png", { type: "image/png" })
    );
    await user.click(screen.getByRole("button", { name: "Upload profile picture" }));
    await confirmStep(user, "Upload picture");

    await waitFor(() => {
      expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe(
        "/api/v1/profile/me/avatar?v=second"
      );
    });

    await user.click(screen.getByRole("button", { name: "Edit Profile Picture" }));
    await user.click(screen.getByRole("button", { name: "Remove profile picture" }));
    await confirmStep(user, "Remove picture");

    await waitFor(() => {
      expect(userMenuButton.querySelector("img")).toBeNull();
    });
    expect(userMenuButton.textContent).toBe("P");
  });

  it("shows a newly signed-in player's own picture, never the previous player's", async () => {
    let isPlayerBSignedIn = false;
    const heldPlayerBProfiles: Array<() => void> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/auth/logout" && method === "POST") {
        return new Response(undefined, { status: 204 });
      }
      if (url === "/api/v1/auth/login" && method === "POST") {
        isPlayerBSignedIn = true;
        return playerBLoginResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        if (!isPlayerBSignedIn) {
          return profileResponse({ avatarUrl: "/avatars/player-a.png" });
        }
        return new Promise<Response>((resolve) => {
          heldPlayerBProfiles.push(() =>
            resolve(profileResponse({ avatarUrl: "/avatars/player-b.png", username: "beekeeper" }))
          );
        });
      }
      // The pages' own requests do not matter here.
      return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    // Player A's picture shows, then A logs out and player B signs in without a reload.
    renderProfileShell();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Open user menu" }).querySelector("img")?.getAttribute("src")
      ).toBe("/avatars/player-a.png");
    });
    const userMenuButton = await switchToPlayerB(user);

    // Until B's profile answers, the button shows B's initials, never A's picture.
    await waitFor(() => expect(heldPlayerBProfiles.length).toBeGreaterThan(0));
    expect(userMenuButton.querySelector("img")).toBeNull();
    expect(userMenuButton.textContent).toBe("BK");

    await act(async () => {
      heldPlayerBProfiles.forEach((release) => release());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/player-b.png");
    });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([
    { save: "upload", method: "PUT", savedAvatarUrl: "/api/v1/profile/me/avatar?v=player-a-new" },
    { save: "removal", method: "DELETE", savedAvatarUrl: null }
  ])(
    "drops player A's late picture $save once player B has signed in",
    async ({ save, method, savedAvatarUrl }) => {
      let isPlayerBSignedIn = false;
      const heldPlayerASaves: Array<() => void> = [];
      const heldPlayerBProfiles: Array<() => void> = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const requestMethod = init?.method ?? "GET";
        if (url === "/api/v1/auth/me" && requestMethod === "GET") {
          return verifiedUserResponse();
        }
        if (url === "/api/v1/auth/logout" && requestMethod === "POST") {
          return new Response(undefined, { status: 204 });
        }
        if (url === "/api/v1/auth/login" && requestMethod === "POST") {
          isPlayerBSignedIn = true;
          return playerBLoginResponse();
        }
        if (url === "/api/v1/profile/me" && requestMethod === "GET") {
          if (!isPlayerBSignedIn) {
            return profileResponse({ avatarUrl: "/api/v1/profile/me/avatar?v=player-a-old" });
          }
          return new Promise<Response>((resolve) => {
            heldPlayerBProfiles.push(() =>
              resolve(profileResponse({ avatarUrl: "/api/v1/profile/me/avatar?v=player-b" }))
            );
          });
        }
        if (url === "/api/v1/profile/me/avatar" && requestMethod === method) {
          return new Promise<Response>((resolve) => {
            heldPlayerASaves.push(() => resolve(profileResponse({ avatarUrl: savedAvatarUrl })));
          });
        }
        // The pages' own requests do not matter here.
        return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
      }) as unknown as typeof fetch;
      const user = userEvent.setup();

      // Player A starts a picture save that waits, then logs out; player B signs in.
      renderProfileShell();
      await user.click(await screen.findByRole("button", { name: "Edit profile" }));
      await user.click(screen.getByRole("button", { name: "Edit Profile Picture" }));
      if (save === "upload") {
        await user.upload(
          screen.getByLabelText("Profile picture upload"),
          new File(["avatar"], "avatar.png", { type: "image/png" })
        );
        await user.click(screen.getByRole("button", { name: "Upload profile picture" }));
        await confirmStep(user, "Upload picture");
      } else {
        await user.click(screen.getByRole("button", { name: "Remove profile picture" }));
        await confirmStep(user, "Remove picture");
      }
      await waitFor(() => expect(heldPlayerASaves).toHaveLength(1));
      const userMenuButton = await switchToPlayerB(user);
      await waitFor(() => expect(heldPlayerBProfiles.length).toBeGreaterThan(0));

      // A's save answers now: it must not bring back A's session or picture.
      await act(async () => {
        heldPlayerASaves[0]!();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(userMenuButton.textContent).toBe("BK");
      expect(userMenuButton.querySelector("img")).toBeNull();
      expect(document.querySelector('img[src*="player-a"]')).toBeNull();

      await act(async () => {
        heldPlayerBProfiles.forEach((release) => release());
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => {
        expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe(
          "/api/v1/profile/me/avatar?v=player-b"
        );
      });
    }
  );

  it.each([
    { save: "upload", savedAvatarUrl: "/api/v1/profile/me/avatar?v=saved" },
    { save: "removal", savedAvatarUrl: null }
  ])(
    "keeps the picture a $save saved when an older menu profile load answers last",
    async ({ save, savedAvatarUrl }) => {
      let holdProfiles = false;
      const heldProfiles: Array<() => void> = [];
      const baseFetch = createProfileRouteFetch();
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/v1/profile/me" && method === "GET") {
          const firstProfile = () => profileResponse({ avatarUrl: "/api/v1/profile/me/avatar?v=first" });
          return holdProfiles
            ? new Promise<Response>((resolve) => {
                heldProfiles.push(() => resolve(firstProfile()));
              })
            : firstProfile();
        }
        if (url === "/api/v1/profile/me/avatar" && (method === "PUT" || method === "DELETE")) {
          return profileResponse({ avatarUrl: savedAvatarUrl });
        }
        return baseFetch(input, init);
      }) as unknown as typeof fetch;
      const user = userEvent.setup();

      renderProfileShell();
      const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });
      await screen.findByRole("heading", { name: "planeswalker" });

      // A menu open starts a profile load that waits until after the save.
      holdProfiles = true;
      await user.click(userMenuButton);
      await waitFor(() => expect(heldProfiles).toHaveLength(1));
      await user.click(userMenuButton);

      await user.click(screen.getByRole("button", { name: "Edit profile" }));
      await user.click(screen.getByRole("button", { name: "Edit Profile Picture" }));
      if (save === "upload") {
        await user.upload(
          screen.getByLabelText("Profile picture upload"),
          new File(["avatar"], "avatar.png", { type: "image/png" })
        );
        await user.click(screen.getByRole("button", { name: "Upload profile picture" }));
        await confirmStep(user, "Upload picture");
      } else {
        await user.click(screen.getByRole("button", { name: "Remove profile picture" }));
        await confirmStep(user, "Remove picture");
      }
      await waitFor(() => {
        expect(userMenuButton.querySelector("img")?.getAttribute("src") ?? null).toBe(savedAvatarUrl);
      });

      await act(async () => {
        heldProfiles[0]!();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(userMenuButton.querySelector("img")?.getAttribute("src") ?? null).toBe(savedAvatarUrl);
      if (savedAvatarUrl === null) {
        expect(userMenuButton.textContent).toBe("P");
      }
    }
  );

  it("self-hosts the display fonts and uses one dark-first design foundation", () => {
    expect(appStyles).toContain("@font-face");
    expect(appStyles).toContain('@import "../assets/mana-font/css/mana.css";');
    expect(appStyles).toContain('url("../assets/fonts/Cinzel-latin.woff2")');
    expect(appStyles).toContain('url("../assets/fonts/CormorantGaramond-latin.woff2")');
    expect(appStyles).toContain('--psl-font-display: "Cinzel", "Trajan Pro", Georgia, serif;');
    expect(appStyles).toContain('--psl-font-body: "Cormorant Garamond", Georgia, serif;');
    expect(normalizedAppStyles).toContain(':root,\n:root[data-psl-theme="dark"]');
    expect(appStyles).toContain("--bg-primary: #0d0b0a;");
    expect(appStyles).toContain("--card-bg: #18120f;");
    expect(appStyles).toContain("--accent-gold: #c9a35f;");
    expect(appStyles).toContain("--accent-red: #873b2c;");
    // The mockups' 36px controls (#784; #684's 44px before them).
    expect(appStyles).toContain("--control-size: 2.25rem;");
    expect(appStyles.match(/--control-size:/g)).toHaveLength(1);
    expect(appStyles).toContain(':root[data-psl-theme="light"]');
    expect(appStyles).not.toContain("Example theme alignment");
    expect(appStyles).toContain(".psl-home-tiles");
  });

  it("uses the demo navbar and text button styling", () => {
    expect(normalizedAppStyles).toContain(
      ".psl-navbar,\n.league-navbar {\n  position: sticky;\n  top: 0;\n  z-index: 40;\n  min-height: var(--psl-header-height);\n  column-gap: 1.375rem;\n  padding: 0 1rem;\n  border-bottom: 1px solid var(--border-color);\n  background: var(--psl-header-bg);\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-main.psl-main-home {\n  padding: 0 1.5rem 0;\n  overflow: hidden;\n}"
    );
    expect(normalizedAppStyles).toContain(".psl-navbar-brand-link {\n  justify-content: center;\n  padding: 0;\n}");
    expect(normalizedAppStyles).toContain(
      ".psl-navbar-brand-link .psl-navbar-brand-image,\n.psl-navbar-brand-static .psl-navbar-brand-image {\n  display: block;\n  width: 2.375rem;\n  height: 2.375rem;\n  max-height: none;\n  object-fit: contain;\n  filter: drop-shadow(0 0 14px rgba(214, 168, 73, 0.22));\n}"
    );
    // Home's 72rem cap (D-225): "caps the page frame and Home's page again" checks it through the cascade.
    expect(cssRule(".psl-home-hero-logo")).toContain("width: 84px;\n  height: 84px;");
    // The tiles' row, two by two on phones: "folds Home into frame 4 on phones" checks them through the cascade.
    expect(normalizedAppStyles).toContain(
      ".psl-avatar-button {\n  width: 2.5rem;\n  height: 2.5rem;\n  justify-content: center;\n  padding: 0;\n  border-color: var(--border-color-strong);\n  border-radius: 8px;\n  background: transparent;\n  color: var(--text-primary);\n  font-family: var(--psl-font-display);\n  font-size: 1rem;\n  font-weight: 700;\n  letter-spacing: 0;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-profile-menu-list {\n  position: absolute;\n  z-index: 10;\n  top: calc(100% + 0.5rem);\n  right: 0;"
    );
  });

  // A rules "##" heading that is an h3, with no "#" heading before it, keeps Bulma's .content h4 look (#684).
  it("keeps a rules subheading at the h4 look when it is an h3", () => {
    expect(cssRule(".content h3.psl-rules-subheading")).toContain(
      "margin-top: 0;\n  margin-bottom: 0.8em;\n  font-family: inherit;\n  font-size: 1.25em;"
    );
  });

  it("keeps home slogan and card descriptions in normal case", () => {
    expect(normalizedAppStyles).toContain(
      ".league-subtitle {\n  color: var(--text-secondary);\n  font-family: var(--psl-font-body);\n  font-size: 1.25rem;\n  text-transform: none;\n}"
    );
    expect(normalizedAppStyles).toContain(
      ".psl-home-tile-copy {\n  color: var(--text-secondary);\n  font-family: var(--psl-font-ui);\n  font-size: 0.8125rem;\n  line-height: 1.35;\n  text-transform: none;\n}"
    );
  });

  it("defines lazy feature routes behind a stable loading boundary", () => {
    const routeSource = readFileSync("src/routes/AppRoutes.tsx", "utf-8");
    const appShellSource = readFileSync("src/app/AppShell.tsx", "utf-8");

    expect(routeSource).not.toContain('from "../features/vault/VaultDeckBuilderPage"');
    expect(routeSource).not.toContain('from "../features/admin/AdminPortalPage"');
    expect(routeSource).not.toContain('from "../features/commissioner/CommissionerPortalPage"');
    expect(routeSource).toContain('import("../features/vault/VaultDeckBuilderPage")');
    expect(routeSource).toContain('import("../features/admin/AdminPortalPage")');
    expect(routeSource).toContain('import("../features/commissioner/CommissionerPortalPage")');
    expect(routeSource).not.toContain("<Suspense");
    expect(appShellSource).toContain("<Suspense");
    expect(appShellSource).toContain('role="status"');
  });

  it("logs out from the demo top navbar", async () => {
    const fetchMock = createProfileRouteFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "planeswalker" })).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    const logoutButton = await screen.findByRole("menuitem", { name: "Logout" });
    fireEvent.click(logoutButton);
    await confirmStep(user, "Sign out");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/auth/logout",
        expect.objectContaining({ method: "POST" })
      );
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Log in" })).toBeTruthy();
    });
    expect(await screen.findByText("Signed out.")).toBeTruthy();
  });

  it("keeps the player signed in when the sign-out request fails, and Sign out tries again (#940)", async () => {
    const fetchMock = createProfileRouteFetch({ logoutResponse: failedLogout });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const logoutCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === "/api/v1/auth/logout").length;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");

    // The session cookie still works, so the step stays open with the error and the player stays signed in.
    const dialog = await findStepDialog("Sign out");
    expect(await within(dialog).findByText("Sign out failed. Try again.")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();
    expect(screen.queryByText("Signed out.")).toBeNull();
    expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();
    expect(logoutCalls()).toBe(1);

    // Sign out again retries.
    await confirmStep(user, "Sign out");
    await waitFor(() => expect(logoutCalls()).toBe(2));
    expect(await within(dialog).findByText("Sign out failed. Try again.")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();

    // Logout isn't left stuck on "Logging out".
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    expect((await screen.findByRole("menuitem", { name: "Logout" })).hasAttribute("disabled")).toBe(false);
  });

  it("keeps the player signed in on a server error, then signs out from the same step once it works (#940)", async () => {
    let logoutFails = true;
    globalThis.fetch = createProfileRouteFetch({
      logoutResponse: () =>
        logoutFails
          ? jsonResponse({ detail: "Service Unavailable" }, { status: 503 })
          : new Response(undefined, { status: 204 })
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");

    const dialog = await findStepDialog("Sign out");
    expect(await within(dialog).findByText("Sign out failed. Try again.")).toBeTruthy();
    expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();
    expect(screen.queryByText("Signed out.")).toBeNull();

    logoutFails = false;
    await confirmStep(user, "Sign out");
    expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    expect(await screen.findByText("Signed out.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("signs out when the sign-out request answers 401, as that session is already over (#940)", async () => {
    globalThis.fetch = createProfileRouteFetch({ logoutResponse: endedSessionLogout }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Sign out");

    expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    expect(await screen.findByText("Signed out.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("still warns before leaving unsaved changes after a failed sign-out (#940)", async () => {
    globalThis.fetch = createProfileRouteFetch({ logoutResponse: failedLogout }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.type(screen.getByLabelText("Current password"), "Current1!");
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Leave without saving");
    const signOutLeave = await findStepDialog("Leave without saving");
    expect(await within(signOutLeave).findByText("Sign out failed. Try again.")).toBeTruthy();
    await user.click(within(signOutLeave).getByRole("button", { name: "Stay" }));

    // Still signed in with the edits, so leaving the page asks again.
    await user.click(screen.getByRole("link", { name: "Go to Home" }));
    expect(await findLeaveDialog()).toBeTruthy();
    expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("Current1!");
  });

  it("signs out with unsaved changes when the sign-out request answers 401, with no second leave warning (#940)", async () => {
    globalThis.fetch = createProfileRouteFetch({ logoutResponse: endedSessionLogout }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();

    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.type(screen.getByLabelText("Current password"), "Current1!");
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
    await confirmStep(user, "Leave without saving");

    expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
    expect(await screen.findByText("Signed out.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // A save the server took before the session ended updates the profile, not the sign-in (#939).
  it("keeps the sign-in step over Profile when a save from before the session ended answers after it (#939)", async () => {
    let answerSave: (response: Response) => void = () => undefined;
    let sessionEnded = false;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return sessionEnded ? endedSessionLogout() : profileResponse();
      }
      if (url === "/api/v1/profile/me" && method === "PATCH") {
        return new Promise<Response>((resolve) => {
          answerSave = resolve;
        });
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    // The typed password stays unsaved while the time zone's save is out.
    await user.type(screen.getByLabelText("Current password"), "Current1!");
    await user.selectOptions(screen.getByLabelText("Time zone"), "America/Los_Angeles");
    await user.click(screen.getByRole("button", { name: "Save time zone" }));
    await confirmStep(user, "Save time zone");

    // The menu's profile load is the first request to find the session ended.
    sessionEnded = true;
    await user.click(screen.getByRole("button", { name: "Open user menu" }));
    const signIn = await screen.findByRole("dialog", { name: "Sign in again" });

    await act(async () => {
      answerSave(profileResponse({ timezone: "America/Los_Angeles" }));
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("dialog", { name: "Sign in again" })).toBe(signIn);
    expect(screen.getByLabelText("Current password").closest("[inert]")).not.toBeNull();
  });

  // A password change ends every session of its player on the server: while one is out, the sign-in step waits for it,
  // so no sign-in races it for the session cookie (#939).
  describe("a session that ends under a password change (#939)", () => {
    // Profile Settings with a typed password change; the user menu's profile load is held, then the change is confirmed
    // and held too, and the menu's load answers that the session ended.
    async function endTheSessionUnderAPasswordChange(login: () => Response = () => verifiedUserResponse()) {
      let answerMenuProfile: (response: Response) => void = () => undefined;
      let answerChange: (response: Response) => void = () => undefined;
      let profileLoads = 0;
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/v1/auth/me" && method === "GET") {
          return verifiedUserResponse();
        }
        if (url === "/api/v1/profile/me" && method === "GET") {
          profileLoads += 1;
          return profileLoads === 2
            ? new Promise<Response>((resolve) => {
                answerMenuProfile = resolve;
              })
            : profileResponse();
        }
        if (url === "/api/v1/auth/password-change" && method === "POST") {
          return new Promise<Response>((resolve) => {
            answerChange = resolve;
          });
        }
        if (url === "/api/v1/auth/login" && method === "POST") {
          return login();
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const loginCalls = () => fetchMock.mock.calls.filter(([url]) => String(url) === "/api/v1/auth/login").length;
      const user = userEvent.setup();
      const answer = async (respond: (response: Response) => void, response: Response) => {
        await act(async () => {
          respond(response);
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
      };

      renderProfileShell();
      await screen.findByRole("heading", { name: "planeswalker" });
      await user.click(screen.getByRole("tab", { name: "Settings" }));
      await user.type(screen.getByLabelText("Current password"), "Current1!");
      await user.type(screen.getByLabelText("New password"), "Passw0rd!");
      await user.click(screen.getByRole("button", { name: "Open user menu" }));
      await user.keyboard("{Escape}");
      await user.click(screen.getByRole("button", { name: "Change password" }));
      await confirmStep(user, "Change password");
      await answer(answerMenuProfile, endedSessionLogout());

      // The page is out of reach, and no sign-in is offered until the change answers.
      expect(screen.getByLabelText("New password").closest("[inert]")).not.toBeNull();
      expect(screen.queryByRole("dialog", { name: "Sign in again" })).toBeNull();
      expect(loginCalls()).toBe(0);
      return { answerChange: (response: Response) => answer(answerChange, response), loginCalls, user };
    }

    it("ends on Log in with the change's own message when it succeeds, and the next account signs in alone", async () => {
      const { answerChange, loginCalls, user } = await endTheSessionUnderAPasswordChange(playerBLoginResponse);

      await answerChange(jsonResponse({ message: "Password changed." }));
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(await screen.findByText("Password changed. Sign in with your new password.")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();

      // Another player signs in on this browser and starts a draft: theirs is the only sign-in, so no answer for the
      // first player can land over their page.
      await user.type(screen.getByLabelText("Username or email"), "beekeeper");
      await user.type(screen.getByLabelText("Password"), "Passw0rd!");
      await user.click(screen.getByRole("button", { name: "Log in" }));
      expect(await screen.findByText("Signed in as beekeeper.")).toBeTruthy();
      await user.click(await screen.findByRole("tab", { name: "Settings" }));
      await user.type(screen.getByLabelText("Current password"), "Bee1!");
      expect(loginCalls()).toBe(1);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByLabelText("Current password").closest("[inert]")).toBeNull();
      expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("Bee1!");
    });

    it("opens the sign-in step for the session that ended once the change fails", async () => {
      const { answerChange, loginCalls, user } = await endTheSessionUnderAPasswordChange();

      await answerChange(
        jsonResponse({ error: { code: "invalid_credentials", message: "Invalid email/username or password." } }, { status: 401 })
      );
      const signIn = await screen.findByRole("dialog", { name: "Sign in again" });
      expect((screen.getByLabelText("New password") as HTMLInputElement).value).toBe("Passw0rd!");

      await user.type(within(signIn).getByLabelText("Username or email"), "planeswalker");
      await user.type(within(signIn).getByLabelText("Password"), "Current1!");
      await user.click(within(signIn).getByRole("button", { name: "Log in" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sign in again" })).toBeNull());
      expect(loginCalls()).toBe(1);
      expect((screen.getByLabelText("New password") as HTMLInputElement).value).toBe("Passw0rd!");
      expect(screen.getByLabelText("New password").closest("[inert]")).toBeNull();
    });
  });

  // Another tab of this browser signs out and someone else signs in: this tab asks who is signed in each time it comes
  // back into view, so its saves never run as a player it doesn't show (#941).
  describe("another tab signs in as someone else (#941)", () => {
    const TAB_USER_IDS: Record<string, string> = { alphaplayer: "user-1", bravoplayer: "user-2" };

    function tabUserResponse(username: string, emailVerified = true): Response {
      return jsonResponse({
        user: {
          id: TAB_USER_IDS[username],
          email: `${username}@example.test`,
          username,
          display_name: null,
          email_verified: emailVerified,
          disabled: false,
          roles: ["member"],
          permissions: [],
          titles: [],
          timezone: null
        }
      });
    }

    // Profile as alphaplayer. tab.signedIn is whom the cookie belongs to now (null: nobody). Each answer is the one the
    // server gives when the request is sent; with tab.holdCheck or tab.holdSave set, it waits for tab.answerCheck (which
    // may answer with another response, such as a failure) or tab.answerSave, oldest first.
    function renderProfileTab() {
      const heldChecks: Array<(response?: Response) => void> = [];
      const heldSaves: Array<() => void> = [];
      const answerLater = async (answer: () => void) => {
        await act(async () => {
          answer();
          await new Promise((wait) => setTimeout(wait, 50));
        });
      };
      const tab = {
        answerCheck: (response?: Response) => answerLater(() => heldChecks.shift()?.(response)),
        answerSave: () => answerLater(() => heldSaves.shift()?.()),
        holdCheck: false,
        holdSave: false,
        signedIn: "alphaplayer" as string | null
      };
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "/api/v1/auth/me" && method === "GET") {
          const answer = tab.signedIn ? tabUserResponse(tab.signedIn) : endedSessionLogout();
          return tab.holdCheck
            ? new Promise<Response>((resolve) => heldChecks.push((response) => resolve(response ?? answer)))
            : answer;
        }
        if (url === "/api/v1/profile/me" && method === "GET") {
          return tab.signedIn ? profileResponse({ username: tab.signedIn }) : endedSessionLogout();
        }
        if (url === "/api/v1/profile/me" && method === "PATCH") {
          const { timezone } = JSON.parse(String(init?.body)) as { timezone?: string | null };
          const answer = profileResponse({ username: tab.signedIn ?? "alphaplayer", timezone: timezone ?? null });
          return tab.holdSave ? new Promise<Response>((resolve) => heldSaves.push(() => resolve(answer))) : answer;
        }
        if (url === "/api/v1/auth/logout" && method === "POST") {
          return new Response(undefined, { status: 204 });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const calls = (path: string, method = "GET") =>
        fetchMock.mock.calls.filter(([url, init]) => String(url) === path && (init?.method ?? "GET") === method).length;
      renderProfileShell();
      return {
        logoutCalls: () => calls("/api/v1/auth/logout", "POST"),
        saveCalls: () => calls("/api/v1/profile/me", "PATCH"),
        sessionChecks: () => calls("/api/v1/auth/me"),
        tab
      };
    }

    async function openTimeZoneStep(user: ReturnType<typeof userEvent.setup>, username = "alphaplayer"): Promise<HTMLElement> {
      await screen.findByRole("heading", { name: username });
      await user.click(screen.getByRole("tab", { name: "Settings" }));
      await user.selectOptions(screen.getByLabelText("Time zone"), "America/Los_Angeles");
      await user.click(screen.getByRole("button", { name: "Save time zone" }));
      return findStepDialog("Save time zone");
    }

    // The tab is hidden or shown again; a test that hides it shows it again before it ends.
    function setVisibility(state: DocumentVisibilityState) {
      Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
      onTestFinished(() => {
        Reflect.deleteProperty(document, "visibilityState");
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }

    // The player leaves the tab (the window's blur and the tab's hide), then shows it again (the two again, back).
    async function leaveTheTab() {
      await act(async () => {
        window.dispatchEvent(new Event("blur"));
        setVisibility("hidden");
      });
    }
    async function showTheTabAgain() {
      await act(async () => {
        setVisibility("visible");
        window.dispatchEvent(new Event("focus"));
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    }

    async function openLogoutStep(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
      await user.click(screen.getByRole("button", { name: "Open user menu" }));
      await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
      return findStepDialog("Leave without saving");
    }

    // The window gets focus and the page becomes visible again, together, as on a return to the tab.
    async function comeBackToTheTab() {
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    }

    async function typeUnsavedPassword(user: ReturnType<typeof userEvent.setup>) {
      await screen.findByRole("heading", { name: "alphaplayer" });
      await user.click(screen.getByRole("tab", { name: "Settings" }));
      await user.type(screen.getByLabelText("Current password"), "Alpha1!");
    }

    it("starts the page over for the player another tab signed in, and says the unsaved changes were dropped", async () => {
      const { sessionChecks, tab } = renderProfileTab();
      const user = userEvent.setup();
      await typeUnsavedPassword(user);
      expect(screen.getByRole("button", { name: "Open user menu" }).textContent).toBe("A");
      const checksBefore = sessionChecks();

      tab.signedIn = "bravoplayer";
      await comeBackToTheTab();

      expect(screen.getByRole("button", { name: "Open user menu" }).textContent).not.toBe("A");
      expect(
        await screen.findByText("Signed in as bravoplayer in another tab. Changes that weren't saved were dropped.")
      ).toBeTruthy();
      expect(screen.getByRole("button", { name: "Open user menu" }).textContent).toBe("B");
      expect(await screen.findByRole("heading", { name: "bravoplayer" })).toBeTruthy();
      // The page started over: alphaplayer's typed password is gone, with no leave warning for it.
      expect(screen.queryByDisplayValue("Alpha1!")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      // Focus and visibility together asked once.
      expect(sessionChecks()).toBe(checksBefore + 1);
    });

    // The step spoke for the first player and their dropped changes: confirming it would sign out the new player.
    it("closes a Logout step the first player hadn't confirmed, so it can't sign out the player another tab signed in", async () => {
      const { logoutCalls, tab } = renderProfileTab();
      const user = userEvent.setup();
      await typeUnsavedPassword(user);
      await openLogoutStep(user);

      tab.signedIn = "bravoplayer";
      await comeBackToTheTab();

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(
        await screen.findByText("Signed in as bravoplayer in another tab. Changes that weren't saved were dropped.")
      ).toBeTruthy();
      expect(await screen.findByRole("heading", { name: "bravoplayer" })).toBeTruthy();
      expect(screen.queryByDisplayValue("Alpha1!")).toBeNull();
      expect(logoutCalls()).toBe(0);
    });

    it("keeps a Logout step open when the same player is still signed in", async () => {
      const { logoutCalls } = renderProfileTab();
      const user = userEvent.setup();
      await typeUnsavedPassword(user);
      const step = await openLogoutStep(user);

      await comeBackToTheTab();

      expect(await findStepDialog("Leave without saving")).toBe(step);
      expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("Alpha1!");
      expect(logoutCalls()).toBe(0);
    });

    it("changes nothing for the same player, keeps an open edit, and asks once while a check is out", async () => {
      const { sessionChecks, tab } = renderProfileTab();
      const user = userEvent.setup();
      await typeUnsavedPassword(user);
      const checksBefore = sessionChecks();

      tab.holdCheck = true;
      await comeBackToTheTab();
      await comeBackToTheTab();
      expect(sessionChecks()).toBe(checksBefore + 1);
      await tab.answerCheck();

      expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("Alpha1!");
      expect(screen.getByLabelText("Current password").closest("[inert]")).toBeNull();
      expect(screen.getByRole("button", { name: "Open user menu" }).textContent).toBe("A");
      expect(screen.queryByText(/in another tab/)).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();

      // Once it answered, the next return asks again.
      tab.holdCheck = false;
      await comeBackToTheTab();
      expect(sessionChecks()).toBe(checksBefore + 2);
    });

    it("ends on Log in with the ended-session message when nobody is signed in any more", async () => {
      const { tab } = renderProfileTab();
      await screen.findByRole("heading", { name: "alphaplayer" });

      tab.signedIn = null;
      await comeBackToTheTab();

      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(await screen.findByText("Your session ended. Sign in again.")).toBeTruthy();
    });

    it("keeps a page with unsaved changes under Sign in again when nobody is signed in, and doesn't ask while it is open", async () => {
      const { sessionChecks, tab } = renderProfileTab();
      const user = userEvent.setup();
      await typeUnsavedPassword(user);

      tab.signedIn = null;
      await comeBackToTheTab();
      const signIn = await screen.findByRole("dialog", { name: "Sign in again" });
      expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("Alpha1!");
      expect(screen.getByLabelText("Current password").closest("[inert]")).not.toBeNull();

      // Under the step, a return to the tab asks nothing, so the step never closes under the player's typing.
      const checksUnderTheStep = sessionChecks();
      tab.signedIn = "bravoplayer";
      await comeBackToTheTab();
      expect(sessionChecks()).toBe(checksUnderTheStep);
      expect(screen.queryByRole("dialog", { name: "Sign in again" })).toBe(signIn);
      expect((screen.getByLabelText("Current password") as HTMLInputElement).value).toBe("Alpha1!");
    });

    // A Logout waits for the check (below), so here another request finds the session ended while the check is out.
    it("ignores a check's late answer once this tab's session has ended", async () => {
      const { sessionChecks, tab } = renderProfileTab();
      const user = userEvent.setup();
      await screen.findByRole("heading", { name: "alphaplayer" });
      const checksBefore = sessionChecks();

      tab.holdCheck = true;
      tab.signedIn = "bravoplayer";
      await comeBackToTheTab();
      expect(sessionChecks()).toBe(checksBefore + 1);
      // The menu's profile load answers 401.
      tab.signedIn = null;
      await user.click(screen.getByRole("button", { name: "Open user menu" }));
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();

      await tab.answerCheck();
      expect(screen.getByRole("form", { name: "Log in" })).toBeTruthy();
      expect(screen.queryByText(/in another tab/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Open user menu" })).toBeNull();
    });

    // A step the first player left open can't change the new player's account (AID-963): a write goes out only once a
    // check started after the tab's latest leave and return, and after the last check before it, confirms its player.
    describe("writes wait for the check", () => {
      it("sends a held write once, after the check finds the same player", async () => {
        const { saveCalls, tab } = renderProfileTab();
        const user = userEvent.setup();
        await openTimeZoneStep(user);

        tab.holdCheck = true;
        await comeBackToTheTab();
        await confirmStep(user, "Save time zone");
        await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(saveCalls()).toBe(0);

        await tab.answerCheck();
        expect(await screen.findByText("Time zone saved.")).toBeTruthy();
        expect(saveCalls()).toBe(1);
      });

      it("never sends a held write when another player is signed in: the page starts over without the step", async () => {
        const { saveCalls, tab } = renderProfileTab();
        const user = userEvent.setup();
        await openTimeZoneStep(user);

        tab.holdCheck = true;
        tab.signedIn = "bravoplayer";
        await comeBackToTheTab();
        await confirmStep(user, "Save time zone");
        await tab.answerCheck();

        expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
        expect(await screen.findByRole("heading", { name: "bravoplayer" })).toBeTruthy();
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(saveCalls()).toBe(0);
      });

      it("fails a held write when the check fails, keeping the edit, and checks again before the retry saves", async () => {
        const { saveCalls, sessionChecks, tab } = renderProfileTab();
        const user = userEvent.setup();
        await openTimeZoneStep(user);

        tab.holdCheck = true;
        await comeBackToTheTab();
        await confirmStep(user, "Save time zone");
        await tab.answerCheck(jsonResponse({ error: { code: "internal_error", message: "Server error." } }, { status: 500 }));

        const step = await findStepDialog("Save time zone");
        expect(await within(step).findByText("Couldn't check who's signed in. Try again.")).toBeTruthy();
        expect((screen.getByLabelText("Time zone") as HTMLSelectElement).value).toBe("America/Los_Angeles");
        expect(saveCalls()).toBe(0);

        const checksAfterTheFailure = sessionChecks();
        tab.holdCheck = false;
        await confirmStep(user, "Save time zone");
        expect(await screen.findByText("Time zone saved.")).toBeTruthy();
        expect(sessionChecks()).toBe(checksAfterTheFailure + 1);
        expect(saveCalls()).toBe(1);
      });

      it("never sends a Logout confirmed while the check is out when another player is signed in, and closes its step", async () => {
        const { logoutCalls, tab } = renderProfileTab();
        const user = userEvent.setup();
        await screen.findByRole("heading", { name: "alphaplayer" });

        tab.holdCheck = true;
        tab.signedIn = "bravoplayer";
        await comeBackToTheTab();
        await user.click(screen.getByRole("button", { name: "Open user menu" }));
        await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
        await confirmStep(user, "Sign out");
        await tab.answerCheck();

        expect(await screen.findByText("Signed in as bravoplayer in another tab.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Open user menu" }).textContent).toBe("B");
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(logoutCalls()).toBe(0);
      });

      // The second check of a return compares the new player with themselves: it never speaks for the first one's write.
      it.each([
        ["never sends it when both checks find the player another tab signed in", "bravoplayer", 0],
        ["sends it once when both checks find the same player", "alphaplayer", 1]
      ])("holds a write over a leave and a return while the check is out: %s", async (_case, signedIn, saves) => {
        const { saveCalls, sessionChecks, tab } = renderProfileTab();
        const user = userEvent.setup();
        await openTimeZoneStep(user);
        const checksBefore = sessionChecks();

        tab.holdCheck = true;
        tab.signedIn = signedIn;
        await comeBackToTheTab();
        await confirmStep(user, "Save time zone");
        await leaveTheTab();
        await showTheTabAgain();
        await tab.answerCheck();
        await tab.answerCheck();

        expect(sessionChecks()).toBe(checksBefore + 2);
        expect(saveCalls()).toBe(saves);
        if (saves) {
          expect(await screen.findByText("Time zone saved.")).toBeTruthy();
        } else {
          expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
        }
      });

      // A leave voids the check that is out: its answer was true before the player left (R5).
      describe("once the tab is left", () => {
        async function confirmTheSaveThenLeave(signedInMeanwhile: string) {
          const controls = renderProfileTab();
          const { saveCalls, tab } = controls;
          const user = userEvent.setup();
          await openTimeZoneStep(user);
          tab.holdCheck = true;
          await comeBackToTheTab();
          await confirmStep(user, "Save time zone");
          await leaveTheTab();
          tab.signedIn = signedInMeanwhile;
          await tab.answerCheck();
          expect(saveCalls()).toBe(0);
          tab.holdCheck = false;
          return { ...controls, user };
        }

        it("never sends a held write on the answer of a check sent before the leave, and sends none for the new player", async () => {
          const { saveCalls } = await confirmTheSaveThenLeave("bravoplayer");
          expect(
            await within(await findStepDialog("Save time zone")).findByText("Couldn't check who's signed in. Try again.")
          ).toBeTruthy();

          await showTheTabAgain();
          expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
          expect(saveCalls()).toBe(0);
        });

        it("sends the same player's retry once, after the return checks again", async () => {
          const { saveCalls, user } = await confirmTheSaveThenLeave("alphaplayer");
          const step = await findStepDialog("Save time zone");
          expect(await within(step).findByText("Couldn't check who's signed in. Try again.")).toBeTruthy();

          await showTheTabAgain();
          await confirmStep(user, "Save time zone");
          expect(await screen.findByText("Time zone saved.")).toBeTruthy();
          expect(saveCalls()).toBe(1);
        });

        it("checks first before a write made while the tab is away, and never sends it for another player", async () => {
          const { saveCalls, sessionChecks, tab } = renderProfileTab();
          const user = userEvent.setup();
          await openTimeZoneStep(user);
          const checksBefore = sessionChecks();

          await leaveTheTab();
          tab.signedIn = "bravoplayer";
          await confirmStep(user, "Save time zone");

          expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
          expect(sessionChecks()).toBe(checksBefore + 1);
          expect(saveCalls()).toBe(0);
        });
      });

      // A focus with no leave since the last check starts a new one: the cookie may have changed, so the last check's
      // answer no longer lets a write go.
      describe("while a check started with no leave since the last one is out", () => {
        async function confirmTheSaveWhileTheSecondCheckIsOut(signedIn: string) {
          const controls = renderProfileTab();
          const { saveCalls, sessionChecks, tab } = controls;
          const user = userEvent.setup();
          await openTimeZoneStep(user);
          await comeBackToTheTab();
          const checksBefore = sessionChecks();

          tab.holdCheck = true;
          tab.signedIn = signedIn;
          await comeBackToTheTab();
          expect(sessionChecks()).toBe(checksBefore + 1);
          await confirmStep(user, "Save time zone");
          await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
          expect(saveCalls()).toBe(0);
          tab.holdCheck = false;
          return { ...controls, user };
        }

        it("never sends the write when the check finds the player another tab signed in", async () => {
          const { saveCalls, tab } = await confirmTheSaveWhileTheSecondCheckIsOut("bravoplayer");
          await tab.answerCheck();

          expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
          expect(saveCalls()).toBe(0);
        });

        // Someone else is signed in, verified or not: the page starts over for them, here on Verify your email (R6).
        it("starts over on Verify your email when the check finds another player who hasn't verified, and never sends the write", async () => {
          const { saveCalls, tab } = await confirmTheSaveWhileTheSecondCheckIsOut("bravoplayer");
          await tab.answerCheck(tabUserResponse("bravoplayer", false));

          expect(await screen.findByRole("heading", { name: "Verify your email" })).toBeTruthy();
          expect(screen.getByText("bravoplayer@example.test")).toBeTruthy();
          expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
          expect(screen.queryByRole("heading", { name: "alphaplayer" })).toBeNull();
          expect(screen.queryByRole("dialog")).toBeNull();
          expect(saveCalls()).toBe(0);
        });

        it("fails the write when the check fails, and checks again before the retry saves", async () => {
          const { saveCalls, sessionChecks, tab, user } = await confirmTheSaveWhileTheSecondCheckIsOut("alphaplayer");
          await tab.answerCheck(jsonResponse({ error: { code: "internal_error", message: "Server error." } }, { status: 500 }));
          expect(
            await within(await findStepDialog("Save time zone")).findByText("Couldn't check who's signed in. Try again.")
          ).toBeTruthy();
          expect(saveCalls()).toBe(0);

          const checksAfterTheFailure = sessionChecks();
          await confirmStep(user, "Save time zone");
          expect(await screen.findByText("Time zone saved.")).toBeTruthy();
          expect(sessionChecks()).toBe(checksAfterTheFailure + 1);
          expect(saveCalls()).toBe(1);
        });

        it("sends the write once, only after the check finds the same player", async () => {
          const { saveCalls, tab } = await confirmTheSaveWhileTheSecondCheckIsOut("alphaplayer");
          await tab.answerCheck();

          expect(await screen.findByText("Time zone saved.")).toBeTruthy();
          expect(saveCalls()).toBe(1);
        });

        it("never sends a write made as the player another tab signed in when the next check finds the first again", async () => {
          const { saveCalls, tab } = renderProfileTab();
          const user = userEvent.setup();
          await screen.findByRole("heading", { name: "alphaplayer" });
          tab.signedIn = "bravoplayer";
          await comeBackToTheTab();
          await openTimeZoneStep(user, "bravoplayer");

          tab.holdCheck = true;
          tab.signedIn = "alphaplayer";
          await comeBackToTheTab();
          await confirmStep(user, "Save time zone");
          await tab.answerCheck();

          expect(await screen.findByText(/^Signed in as alphaplayer in another tab\./)).toBeTruthy();
          expect(await screen.findByRole("heading", { name: "alphaplayer" })).toBeTruthy();
          expect(saveCalls()).toBe(0);
        });
      });

      // The unsent time zone is an unsaved change, so the page stays under Sign in again (#939).
      it("never sends a write whose check finds nobody signed in, and ends the session as for any request", async () => {
        const { saveCalls, tab } = renderProfileTab();
        const user = userEvent.setup();
        await openTimeZoneStep(user);

        tab.holdCheck = true;
        tab.signedIn = null;
        await comeBackToTheTab();
        await confirmStep(user, "Save time zone");
        await tab.answerCheck();

        expect(await screen.findByRole("dialog", { name: "Sign in again" })).toBeTruthy();
        expect((screen.getByLabelText("Time zone") as HTMLSelectElement).value).toBe("America/Los_Angeles");
        expect(saveCalls()).toBe(0);
      });
    });

    // A same-player update (a profile save) is not a change of who is signed in (R2).
    describe("a save from before the switch", () => {
      async function saveUnderTheFirstPlayerThenReturnAsTheSecond() {
        const tabControls = renderProfileTab();
        const { saveCalls, tab } = tabControls;
        const user = userEvent.setup();
        await openTimeZoneStep(user);
        tab.holdSave = true;
        await confirmStep(user, "Save time zone");
        await waitFor(() => expect(saveCalls()).toBe(1));

        tab.holdCheck = true;
        tab.signedIn = "bravoplayer";
        await comeBackToTheTab();
        return tabControls;
      }

      it("still starts over for the new player when the save lands before the check answers", async () => {
        const { tab } = await saveUnderTheFirstPlayerThenReturnAsTheSecond();

        await tab.answerSave();
        await tab.answerCheck();

        expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
        expect(screen.getByRole("button", { name: "Open user menu" }).textContent).toBe("B");
      });

      it("never brings the first player back when the save lands after the switch", async () => {
        const { tab } = await saveUnderTheFirstPlayerThenReturnAsTheSecond();

        await tab.answerCheck();
        expect(await screen.findByText(/^Signed in as bravoplayer in another tab\./)).toBeTruthy();
        await tab.answerSave();

        expect(screen.getByRole("button", { name: "Open user menu" }).textContent).toBe("B");
        expect(await screen.findByRole("heading", { name: "bravoplayer" })).toBeTruthy();
        expect(screen.queryByRole("heading", { name: "alphaplayer" })).toBeNull();
      });
    });

    // A return after a real leave, while a check is out, asks again once that check answers: its answer was true when
    // it was sent, not now (R3).
    describe("a return while a check is out", () => {
      it("asks again after a blur and a hide, and starts over for the player signed in meanwhile", async () => {
        const { sessionChecks, tab } = renderProfileTab();
        await screen.findByRole("heading", { name: "alphaplayer" });
        const checksBefore = sessionChecks();

        tab.holdCheck = true;
        await comeBackToTheTab();
        await act(async () => {
          window.dispatchEvent(new Event("blur"));
          setVisibility("hidden");
        });
        tab.signedIn = "bravoplayer";
        await act(async () => {
          setVisibility("visible");
          window.dispatchEvent(new Event("focus"));
        });
        expect(sessionChecks()).toBe(checksBefore + 1);

        tab.holdCheck = false;
        await tab.answerCheck();
        expect(await screen.findByText("Signed in as bravoplayer in another tab.")).toBeTruthy();
        expect(sessionChecks()).toBe(checksBefore + 2);
      });

      it("asks again after a return the page's visibility alone reports", async () => {
        const { sessionChecks, tab } = renderProfileTab();
        await screen.findByRole("heading", { name: "alphaplayer" });
        const checksBefore = sessionChecks();

        tab.holdCheck = true;
        await act(async () => {
          setVisibility("hidden");
          setVisibility("visible");
        });
        expect(sessionChecks()).toBe(checksBefore + 1);
        await act(async () => setVisibility("hidden"));
        tab.signedIn = "bravoplayer";
        await act(async () => setVisibility("visible"));
        expect(sessionChecks()).toBe(checksBefore + 1);

        tab.holdCheck = false;
        await tab.answerCheck();
        expect(await screen.findByText("Signed in as bravoplayer in another tab.")).toBeTruthy();
        expect(sessionChecks()).toBe(checksBefore + 2);
      });
    });

    it("closes the user menu at the switch, so the first player's late unread count never shows", async () => {
      const unreadUrl = "/api/v1/seasons/notifications?status=unread&limit=25&offset=0";
      const unreadAnswers: Array<() => void> = [];
      let signedIn = "alphaplayer";
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/v1/auth/me") {
          return tabUserResponse(signedIn);
        }
        if (url === "/api/v1/profile/me") {
          return profileResponse({ username: signedIn });
        }
        if (url === unreadUrl) {
          return new Promise<Response>((resolve) =>
            unreadAnswers.push(() =>
              resolve(
                jsonResponse({
                  items: [1, 2, 3].map((id) => homeNotification(id, "Match time", "2026-06-25T12:00:00Z")),
                  pagination: { limit: 25, offset: 0, has_more: false }
                })
              )
            )
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      }) as unknown as typeof fetch;
      const user = userEvent.setup();

      renderShellAt("/season-invites");
      await user.click(await screen.findByRole("button", { name: "Open user menu" }));
      await waitFor(() => expect(unreadAnswers).toHaveLength(1));

      signedIn = "bravoplayer";
      await comeBackToTheTab();
      expect(screen.getByRole("button", { name: "Open user menu" }).textContent).toBe("B");
      await act(async () => {
        unreadAnswers[0]!();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(screen.queryByRole("menu")).toBeNull();

      // The new player's own open: their count is still out, so none shows.
      await user.click(screen.getByRole("button", { name: "Open user menu" }));
      expect(screen.getByRole("menuitem", { name: "Notifications" })).toBeTruthy();
      expect(screen.queryByRole("menuitem", { name: /unread/ })).toBeNull();
    });
  });

  it("keeps backend details out of user-facing session errors", async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ detail: "traceback: internal database host" }), {
        headers: { "Content-Type": "application/json" },
        status: 500
      })
    ) as unknown as typeof fetch;

    renderProfileShell();

    await waitFor(() => {
      expect(screen.getByText("We could not load your session. Please try again.")).toBeTruthy();
    });
    expect(screen.queryByText(/database host/i)).toBeNull();
  });

  it("starts one session retry at a time and keeps the app once it answers", async () => {
    let sessionLoads = 0;
    let answerRetry: (response: Response) => void = () => undefined;
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/auth/me") {
        sessionLoads += 1;
        if (sessionLoads === 1) {
          return jsonResponse({ detail: "Bad Gateway" }, { status: 502 });
        }
        return new Promise<Response>((resolve) => {
          answerRetry = resolve;
        });
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    expect(await screen.findByText("We could not load your session. Please try again.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    const retryButton = screen.getByRole("button", { name: "Trying again" });
    expect(retryButton).toHaveProperty("disabled", true);
    fireEvent.click(retryButton);

    await act(async () => {
      answerRetry(verifiedUserResponse());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByRole("heading", { name: "planeswalker" })).toBeTruthy();
    expect(screen.queryByText("We could not load your session. Please try again.")).toBeNull();
    expect(sessionLoads).toBe(2);
  });

  it("lets Try again run again after a failed retry", async () => {
    let sessionLoads = 0;
    const retryAnswers: Array<(response: Response) => void> = [];
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === "/api/v1/auth/me") {
        sessionLoads += 1;
        if (sessionLoads === 1) {
          return jsonResponse({ detail: "Bad Gateway" }, { status: 502 });
        }
        return new Promise<Response>((resolve) => {
          retryAnswers.push(resolve);
        });
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(screen.getByRole("button", { name: "Trying again" })).toHaveProperty("disabled", true);
    await waitFor(() => expect(retryAnswers).toHaveLength(1));
    await act(async () => {
      retryAnswers[0]!(jsonResponse({ detail: "Bad Gateway" }, { status: 502 }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const retryButton = await screen.findByRole("button", { name: "Try again" });
    expect(retryButton).toHaveProperty("disabled", false);
    await user.click(retryButton);
    await waitFor(() => expect(retryAnswers).toHaveLength(2));
    await act(async () => {
      retryAnswers[1]!(verifiedUserResponse());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await screen.findByRole("heading", { name: "planeswalker" })).toBeTruthy();
  });
});

// The shell alone on any page, so the top bar and user menu are checked without that page's own requests.
function renderShellAt(path: string, onPathChange: (path: string) => void = () => undefined) {
  return render(
    <MemoryDataRouter initialEntries={[path]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route element={<PathRecorder onPathChange={onPathChange} />} path="*" />
        </Route>
      </Routes>
    </MemoryDataRouter>
  );
}

const UPCOMING_SEASON = { state: "upcoming", season_id: "season-2", season_name: "Friday Sealed" };
const NO_SEASON = { state: "none", season_id: null, season_name: null };

// The profile names this season; its picture shows once the shell's own profile load lands.
function mockShellSeason(currentSeason: Record<string, unknown>) {
  const baseFetch = createProfileRouteFetch();
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET"
      ? profileResponse({ avatarUrl: "/avatars/player.png", currentSeason })
      : baseFetch(input, init)
  ) as unknown as typeof fetch;
}

async function waitForShellProfile() {
  const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });
  await waitFor(() => {
    expect(userMenuButton.querySelector("img")?.getAttribute("src")).toBe("/avatars/player.png");
  });
  return userMenuButton;
}

function menuLabels(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent ?? "");
}

function seasonDetailsEnvelope(): Record<string, unknown> {
  return {
    season: {
      id: "season-1",
      name: "Friday Sealed",
      status: "draft",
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
      active_participant_count: 1,
      pending_invite_count: 0,
      current_user_role: "commissioner",
      user_is_participant: true,
      user_has_pending_invite: false,
      lifecycle_phase: "draft",
      can_publish: true,
      publish_blockers: [],
      can_archive: false,
      auto_archive_due_at: null
    }
  };
}

describe("Season link and the user menu's Season entry", () => {
  it("shows Season between Profile and Vault / Deck Builder, linking to the current season", async () => {
    mockShellSeason({ state: "current", season_id: "season-1", season_name: "League Season Alpha" });

    renderShellAt("/profile");

    const primaryNavigation = await screen.findByRole("navigation", { name: "Primary destinations" });
    const seasonLink = await within(primaryNavigation).findByRole("link", { name: "Season: League Season Alpha" });
    // The mobile menu is this same list, stacked by app.css, so the order holds there too.
    expect(within(primaryNavigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
      "Profile",
      "Season",
      "Vault / Deck Builder"
    ]);
    expect(seasonLink.getAttribute("href")).toBe("/seasons/season-1");
    expect(seasonLink.getAttribute("title")).toBe("Season: League Season Alpha");
    expect(seasonLink.getAttribute("aria-current")).toBeNull();
  });

  it("folds the top bar's links into a menu button on phones, which opens them and shuts them on a move (#691)", async () => {
    mockShellSeason({ state: "current", season_id: "season-1", season_name: "League Season Alpha" });
    const user = userEvent.setup();
    const paths: string[] = [];
    let goBack: () => void = () => undefined;
    function BackHandle() {
      const navigate = useNavigate();
      goBack = () => void navigate(-1);
      return null;
    }

    render(
      <MemoryDataRouter initialEntries={["/profile"]}>
        <Routes>
          <Route element={<AppShell />}>
            <Route
              element={
                <>
                  <PathRecorder onPathChange={(path) => paths.push(path)} />
                  <BackHandle />
                </>
              }
              path="*"
            />
          </Route>
        </Routes>
      </MemoryDataRouter>
    );

    const primaryNavigation = await screen.findByRole("navigation", { name: "Primary destinations" });
    const menuButton = screen.getByRole("button", { name: "Menu" });
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(menuButton.getAttribute("aria-controls")).toBe(primaryNavigation.id);
    expect(primaryNavigation.className).not.toContain("is-open");

    await user.click(menuButton);

    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
    expect(primaryNavigation.className).toContain("is-open");

    await user.click(within(primaryNavigation).getByRole("link", { name: "Go to Home" }));

    await waitFor(() => {
      expect(paths.at(-1)).toBe("/home");
    });
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(primaryNavigation.className).not.toContain("is-open");

    // Back to the page it was opened on: it stays shut.
    act(() => goBack());
    await waitFor(() => {
      expect(paths.at(-1)).toBe("/profile");
    });
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(primaryNavigation.className).not.toContain("is-open");
    // Wide screens show the links and no menu button; phones hide the links until the button opens them.
    const rules = cssRules();
    expect(declarations(rules.find((rule) => rule.selector === ".psl-navbar-burger")?.body ?? "", "display")).toEqual([
      "none"
    ]);
    expect(rules.find((rule) => rule.selector === ".psl-navbar .navbar-start:not(.is-open)")?.body).toContain(
      "display: none;"
    );
  });

  it("shuts the phone menu on a tap outside it or on Escape, which gives the keyboard back to the menu button (#790)", async () => {
    mockShellSeason({ state: "current", season_id: "season-1", season_name: "League Season Alpha" });
    const user = userEvent.setup();

    renderShellAt("/profile");

    const primaryNavigation = await screen.findByRole("navigation", { name: "Primary destinations" });
    const menuButton = screen.getByRole("button", { name: "Menu" });

    // A tap inside the menu keeps it open; a tap on the page shuts it, a finger's (pointer events only) as a mouse's.
    await user.click(menuButton);
    expect(primaryNavigation.className).toContain("is-open");
    fireEvent.pointerDown(within(primaryNavigation).getByRole("link", { name: "Go to Home" }), { pointerType: "touch" });
    expect(primaryNavigation.className).toContain("is-open");
    fireEvent.pointerDown(screen.getByRole("main"), { pointerType: "touch" });
    expect(primaryNavigation.className).not.toContain("is-open");
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    await user.click(menuButton);
    fireEvent.pointerDown(document.body, { pointerType: "mouse" });
    expect(primaryNavigation.className).not.toContain("is-open");

    // Escape from a link in the menu shuts it and puts the keyboard on the menu button.
    await user.click(menuButton);
    within(primaryNavigation).getByRole("link", { name: "Go to Home" }).focus();
    await user.keyboard("{Escape}");
    expect(primaryNavigation.className).not.toContain("is-open");
    expect(document.activeElement).toBe(menuButton);

    // The menu button itself still toggles it, the tap on it no outside tap.
    await user.click(menuButton);
    expect(primaryNavigation.className).toContain("is-open");
    await user.click(menuButton);
    expect(primaryNavigation.className).not.toContain("is-open");
  });

  it("keeps one menu open at a time when the keyboard opens the phone menu or the user menu (#790)", async () => {
    mockShellSeason({ state: "current", season_id: "season-1", season_name: "League Season Alpha" });
    const user = userEvent.setup();

    renderShellAt("/profile");

    const primaryNavigation = await screen.findByRole("navigation", { name: "Primary destinations" });
    const menuButton = screen.getByRole("button", { name: "Menu" });
    const avatarButton = screen.getByRole("button", { name: "Open user menu" });

    // The phone menu, then Tab on to the avatar and Enter: a press without a tap outside the phone menu.
    menuButton.focus();
    await user.keyboard("{Enter}");
    expect(primaryNavigation.className).toContain("is-open");
    avatarButton.focus();
    await user.keyboard("{Enter}");
    expect(avatarButton.getAttribute("aria-expanded")).toBe("true");
    expect(within(await screen.findByRole("menu")).getAllByRole("menuitem").length).toBeGreaterThan(0);
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(primaryNavigation.className).not.toContain("is-open");

    // And back: Space on the menu button opens the phone menu and shuts the user menu.
    menuButton.focus();
    await user.keyboard(" ");
    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
    expect(primaryNavigation.className).toContain("is-open");
    expect(within(primaryNavigation).getByRole("link", { name: "Go to Home" })).toBeTruthy();
    expect(avatarButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("names Home PSL on phones, as the mockups' header does, in the capped page frame (#790, D-225)", async () => {
    mockShellSeason({ state: "current", season_id: "season-1", season_name: "League Season Alpha" });

    renderShellAt("/home");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    // Screen readers hear the full title; app.css shows the short one on phones only. On Home it is not a heading: the
    // hero's name is Home's h1 (D-216).
    const title = await waitFor(() => {
      const shown = mainNavigation.querySelector(".psl-navbar-page-title");
      expect(shown?.tagName).toBe("P");
      return shown as HTMLElement;
    });
    const short = title.querySelector(".psl-navbar-title-short");
    expect(short?.textContent).toBe("PSL");
    expect(short?.getAttribute("aria-hidden")).toBe("true");
    expect(title.querySelector(".psl-navbar-title-long")?.textContent).toBe("Progressive Sealed League");
    // Bulma's plain container, under the frame's width cap.
    expect(document.querySelector(".psl-main > .container")?.className).toBe("container");

    // Other pages keep one title.
    cleanup();
    renderShellAt("/profile");
    const profileTitle = await within(
      await screen.findByRole("navigation", { name: "main navigation" })
    ).findByRole("heading", { level: 1, name: "Profile" });
    expect(profileTitle.textContent).toBe("Profile");
  });

  it("links the Season to an upcoming season", async () => {
    mockShellSeason(UPCOMING_SEASON);

    renderShellAt("/home");

    const seasonLink = await screen.findByRole("link", { name: "Season: Friday Sealed" });
    expect(seasonLink.getAttribute("href")).toBe("/seasons/season-2");
  });

  it.each([
    ["/seasons/season-2", "page"],
    ["/seasons/season-2/season-vault-deck-builder", "page"],
    ["/seasons/season-2/matches/match-1", "page"],
    ["/seasons/season-20", null],
    ["/seasons/season-3", null],
    ["/vault", null]
  ])("highlights the Season link on %s: %s", async (path, ariaCurrent) => {
    mockShellSeason(UPCOMING_SEASON);

    renderShellAt(path);

    const seasonLink = await screen.findByRole("link", { name: "Season: Friday Sealed" });
    expect(seasonLink.getAttribute("aria-current")).toBe(ariaCurrent);
  });

  it.each([
    // The current season's workspace belongs to the Season link alone.
    ["/seasons/season-2/season-vault-deck-builder", "page", null],
    ["/seasons/season-2/season-vault-deck-builder?open=decks", "page", null],
    // Another season's workspace keeps today's rule.
    ["/seasons/season-3/season-vault-deck-builder", null, "page"],
    ["/vault", null, "page"]
  ])("marks one top-bar link on %s: Season %s, Vault / Deck Builder %s", async (path, seasonCurrent, vaultCurrent) => {
    mockShellSeason(UPCOMING_SEASON);

    renderShellAt(path);

    const seasonLink = await screen.findByRole("link", { name: "Season: Friday Sealed" });
    expect(seasonLink.getAttribute("aria-current")).toBe(seasonCurrent);
    expect(screen.getByRole("link", { name: "Go to Vault / Deck Builder" }).getAttribute("aria-current")).toBe(
      vaultCurrent
    );
  });

  it("shows no Season link and no season menu entries without a current or upcoming season", async () => {
    mockShellSeason(NO_SEASON);
    const user = userEvent.setup();

    renderShellAt("/season-invites");
    const userMenuButton = await waitForShellProfile();

    expect(screen.queryByRole("link", { name: /Season/ })).toBeNull();
    await user.click(userMenuButton);
    expect(menuLabels()).toEqual(["Notifications", "Settings", "Logout"]);
  });

  const ALPHA_SEASON = { state: "current", season_id: "season-1", season_name: "League Season Alpha" };
  const WITH_SEASON = ["Home", "Profile", "Season", "Vault / Deck Builder"];
  const WITHOUT_SEASON = ["Home", "Profile", "Vault / Deck Builder"];

  // The slot is held only when this browser's last profile answer had a season, so a seasonless player's nav never moves.
  it.each([
    ["the last answer had a season, and so does this one", "true", ALPHA_SEASON, true, WITH_SEASON, "true"],
    ["the last answer had a season, and the season has ended", "true", NO_SEASON, true, WITHOUT_SEASON, "false"],
    ["the last answer had no season, and neither does this one", "false", NO_SEASON, false, WITHOUT_SEASON, "false"],
    ["there is no last answer, and this one has a season", null, ALPHA_SEASON, false, WITH_SEASON, "true"],
    ["the last answer had a season, and this load fails", "true", "error", true, WITHOUT_SEASON, "true"],
    ["there is no last answer, and this load fails", null, "error", false, WITHOUT_SEASON, null]
  ] as const)(
    "holds the Season link's slot while the profile loads only if the last answer had a season: %s (#687)",
    async (_name, storedBefore, answer, holdsSlot, itemsAfter, storedAfter) => {
      if (storedBefore !== null) {
        localStorage.setItem(SEASON_LINK_STORAGE_KEY, storedBefore);
      }
      let answerProfile: ((response: Response) => void) | undefined;
      const baseFetch = createProfileRouteFetch();
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === "/api/v1/profile/me" && (init?.method ?? "GET") === "GET"
          ? new Promise<Response>((resolve) => {
              answerProfile = resolve;
            })
          : baseFetch(input, init)
      ) as unknown as typeof fetch;

      renderShellAt("/profile");

      const primaryNavigation = await screen.findByRole("navigation", { name: "Primary destinations" });
      const itemTexts = () => Array.from(primaryNavigation.children, (item) => item.textContent);
      const slot = primaryNavigation.querySelector<HTMLElement>(".psl-navbar-item-placeholder");
      expect(within(primaryNavigation).queryByRole("link", { name: /Season/ })).toBeNull();
      if (holdsSlot) {
        // The slot has the link's class and text, so the same box, but no one can see, reach or hear it.
        expect(itemTexts()).toEqual(WITH_SEASON);
        expect(primaryNavigation.children[2]).toBe(slot);
        expect(slot?.tagName).toBe("SPAN");
        expect(slot?.className).toBe("navbar-item psl-navbar-item-placeholder");
        expect(slot?.getAttribute("aria-hidden")).toBe("true");
        expect(cssRule(".psl-navbar-item-placeholder")).toContain("visibility: hidden;");
      } else {
        expect(slot).toBeNull();
        expect(itemTexts()).toEqual(WITHOUT_SEASON);
      }

      // The top bar shows before the shell asks for the profile, and an answer sent before the request is lost.
      await waitFor(() => expect(answerProfile).toBeDefined());
      answerProfile!(
        answer === "error"
          ? jsonResponse({ error: { code: "server_error", message: "Server error" } }, { status: 500 })
          : profileResponse({ avatarUrl: "/avatars/player.png", currentSeason: answer })
      );
      if (answer !== "error") {
        await waitForShellProfile();
      }
      await waitFor(() => {
        expect(itemTexts()).toEqual(itemsAfter);
      });

      expect(primaryNavigation.querySelector(".psl-navbar-item-placeholder")).toBeNull();
      expect(localStorage.getItem(SEASON_LINK_STORAGE_KEY)).toBe(storedAfter);
    }
  );

  it("opens the season page from the top bar's Season link", async () => {
    mockShellSeason(UPCOMING_SEASON);
    const paths: string[] = [];
    const user = userEvent.setup();

    renderShellAt("/season-invites", (nextPath) => paths.push(nextPath));
    await user.click(await screen.findByRole("link", { name: "Season: Friday Sealed" }));

    await waitFor(() => expect(paths.at(-1)).toBe("/seasons/season-2"));
    // The season page names its season in its own header band, so the top bar says just "Season" (#704).
    const mainNavigation = screen.getByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { level: 1 }).textContent).toBe("Season");
  });

  it("shows the Season link once the player accepts a season invite", async () => {
    let currentSeason: Record<string, unknown> = NO_SEASON;
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({ avatarUrl: "/avatars/player.png", currentSeason });
      }
      if (url === "/api/v1/seasons/invites/lookup" && method === "POST") {
        return pendingInviteLookupResponse();
      }
      if (url === "/api/v1/seasons/invites/accept" && method === "POST") {
        currentSeason = UPCOMING_SEASON;
        return jsonResponse(inviteEnvelope("accepted"));
      }
      return baseFetch(input, init);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    render(
      <MemoryDataRouter initialEntries={["/season-invites#token=invite-token"]}>
        <AppRoutes />
      </MemoryDataRouter>
    );
    await waitForShellProfile();
    expect(screen.queryByRole("link", { name: /Season/ })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Accept invite" }));
    expect(within(await findStepDialog("Accept invite")).getByText("Accept this season invite?")).toBeTruthy();
    await confirmStep(user, "Accept invite");
    // The outcome stays on the page (#754).
    expect(await screen.findByRole("heading", { name: "You're in" })).toBeTruthy();

    expect(await screen.findByRole("link", { name: "Season: Friday Sealed" })).toBeTruthy();
  });

  it("names the season invite page in the navbar, and the invite's season in its card (#699, #751)", async () => {
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/seasons/invites/lookup" ? pendingInviteLookupResponse() : baseFetch(input, init)
    ) as unknown as typeof fetch;

    render(
      <MemoryDataRouter initialEntries={["/season-invites#token=invite-token"]}>
        <AppRoutes />
      </MemoryDataRouter>
    );

    expect(await screen.findByRole("button", { name: "Accept invite" })).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["Season Invite"]);
    expect(screen.getByRole("heading", { level: 2, name: "Friday Sealed" })).toBeTruthy();
    expect(screen.queryByText("Review the invite from your email link, then accept or decline it.")).toBeNull();
  });

  it("shows the Season link once the player accepts an invite from their notifications", async () => {
    let currentSeason: Record<string, unknown> = NO_SEASON;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({ avatarUrl: "/avatars/player.png", currentSeason });
      }
      if (url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" && method === "GET") {
        return jsonResponse({
          items: [seasonInviteNotificationResponse()],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      if (url === "/api/v1/seasons/notifications/notification-1/read" && method === "POST") {
        return jsonResponse({ notification: seasonInviteNotificationResponse("read") });
      }
      if (url === "/api/v1/seasons/invites/invite-1/accept" && method === "POST") {
        currentSeason = UPCOMING_SEASON;
        return jsonResponse(inviteEnvelope("accepted"));
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    await waitForShellProfile();
    // A profile edit under way keeps its draft through the reload.
    await user.click(screen.getByRole("button", { name: "Edit profile" }));
    await user.clear(screen.getByRole("textbox", { name: "Username" }));
    await user.type(screen.getByRole("textbox", { name: "Username" }), "spellslinger");
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
    await user.click(await screen.findByRole("button", { name: "Accept invite" }));
    await confirmStep(user, "Accept invite");

    expect(await screen.findByRole("link", { name: "Season: Friday Sealed" })).toBeTruthy();
    // The Profile shows the season joined too, without a reload (#707).
    await user.click(screen.getByRole("tab", { name: "Season" }));
    expect(((await screen.findByRole("combobox", { name: "Season" })) as HTMLSelectElement).value).toBe("season-2");
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    expect(screen.getByRole("region", { name: "Friday Sealed" })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "Username" }) as HTMLInputElement).value).toBe("spellslinger");
  });

  it("keeps a profile save that lands while the invite's profile reload is out, with the season joined (#707)", async () => {
    let currentSeason: Record<string, unknown> = NO_SEASON;
    let username = "planeswalker";
    // After the accept, each profile load is worked out when asked and answered when the test says.
    let holdProfileLoads = false;
    const heldProfileLoads: Array<() => void> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        return verifiedUserResponse();
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        const reply = profileResponse({ avatarUrl: "/avatars/player.png", currentSeason, username });
        return holdProfileLoads ? new Promise<Response>((resolve) => heldProfileLoads.push(() => resolve(reply))) : reply;
      }
      if (url === "/api/v1/profile/me" && method === "PATCH") {
        username = (JSON.parse(String(init?.body)) as { username: string }).username;
        return profileResponse({ avatarUrl: "/avatars/player.png", currentSeason, username });
      }
      if (url === "/api/v1/seasons/notifications?status=unread&limit=25&offset=0" && method === "GET") {
        return jsonResponse({
          items: [seasonInviteNotificationResponse()],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      if (url === "/api/v1/seasons/notifications/notification-1/read" && method === "POST") {
        return jsonResponse({ notification: seasonInviteNotificationResponse("read") });
      }
      if (url === "/api/v1/seasons/invites/invite-1/accept" && method === "POST") {
        currentSeason = UPCOMING_SEASON;
        holdProfileLoads = true;
        return jsonResponse(inviteEnvelope("accepted"));
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderProfileShell();
    await screen.findByRole("heading", { name: "planeswalker" });
    await waitForShellProfile();
    await user.click(screen.getByRole("button", { name: "Edit profile" }));
    await user.clear(screen.getByRole("textbox", { name: "Username" }));
    await user.type(screen.getByRole("textbox", { name: "Username" }), "spellslinger");
    await user.click(screen.getByRole("tab", { name: /^Notifications/ }));
    await user.click(await screen.findByRole("button", { name: /You're invited to Friday Sealed/ }));
    await user.click(await screen.findByRole("button", { name: "Accept invite" }));
    await confirmStep(user, "Accept invite");
    // The accept's step closes once the invite's read has answered.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(heldProfileLoads.length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "Save" }));
    await confirmStep(user, "Save profile summary");
    await screen.findByRole("heading", { name: "spellslinger" });
    // The reloads the accept started answer now, with the profile as it was before the save; act waits past them.
    await act(async () => heldProfileLoads.forEach((answer) => answer()));

    expect(screen.getByRole("heading", { name: "spellslinger" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "planeswalker" })).toBeNull();
    expect(screen.getByRole("link", { name: "Season: Friday Sealed" })).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Dashboard" }));
    expect(screen.getByRole("region", { name: "Friday Sealed" })).toBeTruthy();
  });

  it("drops the Season link once the player removes themselves from the season", async () => {
    let currentSeason: Record<string, unknown> = {
      state: "upcoming",
      season_id: "season-1",
      season_name: "Friday Sealed"
    };
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/v1/auth/me" && method === "GET") {
        // A season commissioner, who opens the Commissioner portal's Manage Season section (#521).
        return verifiedUserResponse("Planeswalker", ["season_settings.write"]);
      }
      if (url === "/api/v1/profile/me" && method === "GET") {
        return profileResponse({ avatarUrl: "/avatars/player.png", currentSeason });
      }
      if (url === "/api/v1/seasons/season-1" && method === "GET") {
        return jsonResponse(seasonDetailsEnvelope());
      }
      if (url.startsWith("/api/v1/seasons/season-1/participants") && method === "GET") {
        return jsonResponse({
          items: [
            {
              id: "participant-1",
              user: { id: "user-1", username: "planeswalker", display_name: "Planeswalker" },
              role: "commissioner",
              status: "active",
              joined_via: "commissioner_action",
              joined_at: "2026-05-25T12:00:00Z",
              removed_at: null,
              available_actions: ["remove"]
            }
          ],
          pending_invites: [],
          capabilities: { can_invite_users: true, can_remove_participants: true },
          pagination: { limit: 50, offset: 0, has_more: false }
        });
      }
      if (url === "/api/v1/seasons/season-1/participants/user-1" && method === "DELETE") {
        currentSeason = NO_SEASON;
        return new Response(null, { status: 204 });
      }
      // The page's other panels do not matter here.
      return jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 });
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    render(
      <MemoryDataRouter initialEntries={["/commissioner/seasons/season-1/manage"]}>
        <AppRoutes />
      </MemoryDataRouter>
    );
    expect(await screen.findByRole("link", { name: "Season: Friday Sealed" })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Remove Planeswalker" }));
    await confirmStep(user, "Remove player");

    expect(await screen.findByText("Participant removed.")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByRole("link", { name: "Season: Friday Sealed" })).toBeNull();
    });
  });
});

describe("The user menu's portals, Notifications and Settings (#690)", () => {
  const NOTIFICATIONS_URL = "/api/v1/seasons/notifications?status=unread&limit=25&offset=0";
  const unreadNotifications = [1, 2, 3].map((id) => homeNotification(id, "Match time", "2026-06-25T12:00:00Z"));

  // Each Home tile case, with the same people: the menu's Commissioner and Admin follow the tiles' rule.
  it.each([
    ["a player", [], undefined, ["Notifications", "Settings", "Logout"]],
    ["a commissioner", ["season_settings.write"], undefined, ["Commissioner", "Notifications", "Settings", "Logout"]],
    ["an Admin-section member", ["user_management.read"], undefined, ["Admin", "Notifications", "Settings", "Logout"]],
    // The admin role opens both portals without a permission of its own (#720, AID-901).
    ["the admin role", [], ["admin"], ["Commissioner", "Admin", "Notifications", "Settings", "Logout"]]
  ])("lists what %s may open, and none of the top bar's links", async (_who, permissions, roles, labels) => {
    mockHome({ currentSeason: UPCOMING_SEASON, permissions, roles });
    const user = userEvent.setup();

    renderShellAt("/season-invites");
    await screen.findByRole("link", { name: "Season: Friday Sealed" });
    await user.click(screen.getByRole("button", { name: "Open user menu" }));

    expect(screen.getByRole("menu")).toBeTruthy();
    expect(menuLabels()).toEqual(labels);
  });

  it.each([
    ["Commissioner", "/commissioner"],
    ["Admin", "/admin"],
    // Home's All notifications link opens the same view (#742).
    ["Notifications", "/profile?tab=notifications"],
    ["Settings", "/profile?tab=settings"]
  ])("opens %s from the menu, as Home and Profile do", async (label, path) => {
    mockHome({ currentSeason: NO_SEASON, roles: ["admin"] });
    const paths: string[] = [];
    const user = userEvent.setup();

    renderShellAt("/season-invites", (nextPath) => paths.push(nextPath));
    await user.click(await screen.findByRole("button", { name: "Open user menu" }));
    await user.click(screen.getByRole("menuitem", { name: label }));

    await waitFor(() => expect(paths.at(-1)).toBe(path));
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([
    ["/commissioner", ["Admin", "Notifications", "Settings", "Logout"]],
    ["/commissioner/seasons/season-2/manage", ["Admin", "Notifications", "Settings", "Logout"]],
    ["/admin/users", ["Commissioner", "Notifications", "Settings", "Logout"]],
    // Profile's own buttons open its Notifications and Settings.
    ["/profile", ["Commissioner", "Admin", "Logout"]],
    ["/profile?tab=notifications", ["Commissioner", "Admin", "Logout"]]
  ])("leaves out the entry for the page it opens on: %s", async (path, labels) => {
    mockHome({ currentSeason: NO_SEASON, roles: ["admin"] });
    const user = userEvent.setup();

    renderShellAt(path);
    await user.click(await screen.findByRole("button", { name: "Open user menu" }));

    expect(menuLabels()).toEqual(labels);
  });

  // Through the real routes and guards: Home and the menu offer Commissioner to exactly whom its page lets in (AID-901).
  it.each([
    ["an ordinary member", [], undefined, false, false],
    ["a member with only audit.read", ["audit.read"], undefined, false, true],
    ["a Commissioner-only user", ["season_settings.write"], undefined, true, false],
    ["the admin role with no grants", [], ["admin"], true, true]
  ])(
    "offers Commissioner on Home and in the menu only where its page opens: %s",
    async (_who, permissions, roles, seesCommissioner, seesAdmin) => {
      const DASHBOARD_URL = "/api/v1/seasons/commissioner/dashboard";
      const baseFetch = mockHome({ currentSeason: NO_SEASON, permissions, roles });
      const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === DASHBOARD_URL
          ? Promise.resolve(jsonResponse({ focus: "none", season: null, current_week_label: null, members: [] }))
          : baseFetch(input, init)
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderHomeShell();
      await screen.findByRole("region", { name: "You're not in a season right now" });
      expect(homeTileTitles().includes("Commissioner")).toBe(seesCommissioner);
      expect(homeTileTitles().includes("Admin")).toBe(seesAdmin);
      await user.click(screen.getByRole("button", { name: "Open user menu" }));
      expect(menuLabels().includes("Commissioner")).toBe(seesCommissioner);
      expect(menuLabels().includes("Admin")).toBe(seesAdmin);

      if (seesCommissioner) {
        // The guard lets them in: the dashboard loads, with no refusal.
        await user.click(screen.getByRole("menuitem", { name: "Commissioner" }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(DASHBOARD_URL, expect.anything()));
        expect(await screen.findByRole("heading", { name: "Commissioner portal" })).toBeTruthy();
        expect(screen.queryByText("You do not have permission to view this page.")).toBeNull();
      }
    }
  );

  it("shows the newer open's count when an older open's unread load answers last", async () => {
    const baseFetch = mockHome({ currentSeason: NO_SEASON });
    const answers: Array<(count: number) => void> = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === NOTIFICATIONS_URL
        ? new Promise<Response>((resolve) =>
            answers.push((count) =>
              resolve(
                jsonResponse({
                  items: unreadNotifications.slice(0, count),
                  pagination: { limit: 25, offset: 0, has_more: false }
                })
              )
            )
          )
        : baseFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderShellAt("/season-invites");
    const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });
    await user.click(userMenuButton);
    await user.click(userMenuButton);
    await user.click(userMenuButton);
    await waitFor(() => expect(answers).toHaveLength(2));

    // The newer open answers first with 2, the older one last with 3.
    await act(async () => answers[1]!(2));
    expect(await screen.findByRole("menuitem", { name: "Notifications, 2 unread" })).toBeTruthy();
    await act(async () => {
      answers[0]!(3);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.getByRole("menuitem", { name: "Notifications, 2 unread" })).toBeTruthy();
  });

  it("loads the unread count when the menu opens, shows it once it answers and names it in words", async () => {
    const baseFetch = mockHome({ currentSeason: UPCOMING_SEASON, notifications: unreadNotifications });
    const answers: Array<() => void> = [];
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === NOTIFICATIONS_URL
        ? new Promise<Response>((resolve) => answers.push(() => resolve(baseFetch(input, init))))
        : baseFetch(input, init)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderShellAt("/season-invites");
    await screen.findByRole("link", { name: "Season: Friday Sealed" });
    // No page asks for it until the menu opens.
    expect(answers).toHaveLength(0);

    const userMenuButton = screen.getByRole("button", { name: "Open user menu" });
    await user.click(userMenuButton);
    await waitFor(() => expect(answers).toHaveLength(1));
    // No count until the load answers.
    const notifications = screen.getByRole("menuitem", { name: "Notifications" });
    expect(notifications.querySelector(".psl-home-badge")).toBeNull();

    await act(async () => answers[0]!());
    const counted = await screen.findByRole("menuitem", { name: "Notifications, 3 unread" });
    expect(counted.querySelector(".psl-home-badge [aria-hidden='true']")?.textContent).toBe("3");

    // Each open loads it again, with no count until that load answers.
    await user.click(userMenuButton);
    await user.click(userMenuButton);
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(screen.getByRole("menuitem", { name: "Notifications" }).querySelector(".psl-home-badge")).toBeNull();
    await act(async () => answers[1]!());
    expect(await screen.findByRole("menuitem", { name: "Notifications, 3 unread" })).toBeTruthy();
  });

  it("asks for no unread count on Profile, where the menu leaves Notifications out", async () => {
    const fetchMock = mockHome({ currentSeason: NO_SEASON });
    const profileLoads = () => fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/profile/me").length;
    const user = userEvent.setup();

    renderShellAt("/profile");
    const userMenuButton = await screen.findByRole("button", { name: "Open user menu" });
    await waitFor(() => expect(profileLoads()).toBeGreaterThan(0));
    const loadsBeforeOpen = profileLoads();
    await user.click(userMenuButton);
    // The open's own profile load goes out; a count request would follow it.
    await waitFor(() => expect(profileLoads()).toBe(loadsBeforeOpen + 1));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(menuLabels()).toEqual(["Logout"]);
    expect(fetchMock).not.toHaveBeenCalledWith(NOTIFICATIONS_URL, expect.anything());
  });

  it("shows Notifications without a count when the unread load fails", async () => {
    const fetchMock = mockHome({ currentSeason: NO_SEASON, notifications: "error" });
    const user = userEvent.setup();

    renderShellAt("/season-invites");
    await user.click(await screen.findByRole("button", { name: "Open user menu" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(NOTIFICATIONS_URL, expect.anything()));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const notifications = screen.getByRole("menuitem", { name: "Notifications" });
    expect(notifications.querySelector(".psl-home-badge")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Home page (#742, #744)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows a player's season band, Your week and two tiles at a glance", async () => {
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      notifications: [
        homeNotification(4, "Troi set your Week 3 match time", "2026-12-15T15:00:00Z"),
        homeNotification(3, "Season 4 rules were updated", "2026-12-12T15:00:00Z"),
        homeNotification(2, "Worf confirmed your Week 2 result", "2026-12-11T15:00:00Z"),
        homeNotification(1, "Season 4 settings changed", "2026-12-10T15:00:00Z")
      ],
      pinToday: true
    });

    renderHomeShell();

    // The header: an 84px logo beside the name and the tagline, "deck" in lower case.
    // The navbar's symbol, there from the session check on (#770), and Home's own.
    await waitFor(() => {
      expect(screen.getAllByRole("img", { name: "PSL league symbol" })).toHaveLength(2);
    });
    expect(document.querySelector(".psl-home-hero-logo")?.getAttribute("width")).toBe("84");
    expect(screen.getByText("Progressive Sealed League", { selector: ".psl-home-hero-name" })).toBeTruthy();
    expect(screen.getByText("Build your deck. Battle each season. Become a legend.")).toBeTruthy();

    // The season band: the eyebrow, the name once, the stage, the week and its dates, and Continue season.
    const season = await screen.findByRole("region", { name: "Season 4" });
    expect(within(season).getByText("Current season")).toBeTruthy();
    expect(await within(season).findByText("Regular season · Week 3 of 9 · Sun, Dec 13 – Sat, Dec 19")).toBeTruthy();
    expect(within(season).getByText("Active")).toBeTruthy();
    expect(within(season).getAllByText("Season 4")).toHaveLength(1);
    expect(within(season).getByRole("link", { name: "Continue season" }).getAttribute("href")).toBe("/seasons/season-1");

    // Your week: this week's match from the schedule, the standing, the Weekly Add and what's new.
    const week = screen.getByRole("region", { name: "Your week" });
    const match = within(week).getByRole("article", { name: "Your match" });
    expect(await within(match).findByText("vs Troi")).toBeTruthy();
    expect(within(match).getByText("Week 3")).toBeTruthy();
    expect(within(match).getByText("Time not set")).toBeTruthy();
    expect(within(match).getByRole("link", { name: "Agree a time" }).getAttribute("href")).toBe(
      "/seasons/season-1/matches/match-3"
    );

    const standing = within(week).getByRole("article", { name: "Standing" });
    expect(within(standing).getByText("3rd")).toBeTruthy();
    expect(within(standing).getByText("of 9")).toBeTruthy();
    expect(within(standing).getByText("3–1 · 75% win rate")).toBeTruthy();
    expect(within(standing).getByRole("link", { name: "League table" }).getAttribute("href")).toBe("/seasons/season-1");

    const weeklyAdd = within(week).getByRole("article", { name: "Weekly Add" });
    expect(within(weeklyAdd).getByText("2 packs left")).toBeTruthy();
    expect(within(weeklyAdd).getByText("For this season")).toBeTruthy();
    expect(await within(weeklyAdd).findByRole("button", { name: "Open Weekly Add" })).toBeTruthy();

    // The latest three of the unread notifications Home loads for the badge.
    const notifications = within(week).getByRole("article", { name: "Notifications" });
    expect(await within(notifications).findByText("4 unread notifications")).toBeTruthy();
    expect(
      within(notifications)
        .getAllByRole("listitem")
        .map((item) => item.querySelector(".psl-notification-item-title")?.textContent)
    ).toEqual(["Troi set your Week 3 match time", "Season 4 rules were updated", "Worf confirmed your Week 2 result"]);

    // Go to: a player gets Profile, with the unread badge, and Vault / Deck Builder.
    expect(homeTileTitles()).toEqual(["Profile", "Vault / Deck Builder"]);
    const profileTile = within(screen.getByRole("navigation", { name: "League destinations" })).getByRole("link", {
      name: /^Profile\b/
    });
    expect(profileTile.getAttribute("href")).toBe("/profile");
    expect(within(profileTile).getByText("4 unread notifications")).toBeTruthy();
    // The hero's name is the page's one h1 (#684, D-216).
    expect(headingProblems()).toEqual([]);
  });

  it.each([
    ["a player", [], undefined, ["Profile", "Vault / Deck Builder"]],
    ["a commissioner", ["season_settings.write"], undefined, ["Profile", "Vault / Deck Builder", "Commissioner"]],
    // An Admin section's permission opens Admin only: Commissioner shows to whom its page lets in (AID-901).
    ["an Admin-section member", ["user_management.read"], undefined, ["Profile", "Vault / Deck Builder", "Admin"]],
    ["an admin", [], ["admin"], ["Profile", "Vault / Deck Builder", "Commissioner", "Admin"]]
  ])("gives %s their tiles in one row, by today's permission rules", async (_who, permissions, roles, titles) => {
    mockHome({ currentSeason: NO_SEASON, permissions, roles });
    const hrefs: Record<string, string> = {
      Admin: "/admin",
      Commissioner: "/commissioner",
      Profile: "/profile",
      "Vault / Deck Builder": "/vault"
    };

    renderHomeShell();

    await screen.findByRole("region", { name: "You're not in a season right now" });
    expect(homeTileTitles()).toEqual(titles);
    const tiles = document.querySelector(".psl-home-tiles");
    expect(tiles?.children).toHaveLength(titles.length);
    expect(
      Array.from(tiles?.querySelectorAll("a") ?? [], (tile) => tile.getAttribute("href"))
    ).toEqual(titles.map((title) => hrefs[title]));
  });

  // The Weekly Add card ends in a card link like the others, not the season workspace's button (#783).
  it("gives the Weekly Add card the other cards' link: Open Weekly Add ›, at their size", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true });

    renderHomeShell();

    const week = await screen.findByRole("region", { name: "Your week" });
    const link = await within(within(week).getByRole("article", { name: "Weekly Add" })).findByRole("button", {
      name: "Open Weekly Add"
    });
    // The weeks may still be loading (D-222): compare the link once it is ready, not in its disabled look.
    await waitFor(() => {
      expect(link.getAttribute("aria-disabled")).toBe("false");
    });
    const leagueTable = within(week).getByRole("link", { name: "League table" });
    expect(link.textContent).toBe("Open Weekly Add ›");
    expect(link.querySelector('[aria-hidden="true"]')?.textContent).toBe(" ›");
    expect(link.className).toBe(leagueTable.className);
    // The button rule's 36px minimum doesn't reach it: it keeps the card links' 24px target and 13px text.
    for (const property of [
      "color",
      "cursor",
      "display",
      "font-size",
      "font-weight",
      "line-height",
      "padding",
      "padding-top",
      "margin-bottom"
    ]) {
      expect(cascadedValue(link, property), property).toBe(cascadedValue(leagueTable, property));
    }
    expect(cascadedValue(link, "min-block-size")).toBe(cascadedValue(leagueTable, "min-height"));
    expect(cascadedValue(leagueTable, "min-height")).toBe("1.5rem");
  });

  // AID-716: the keyboard reaches and opens it from Home as a click does.
  it("reaches the Weekly Add card's link with Tab and opens Weekly Add with Enter", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true });
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    const user = userEvent.setup();

    renderHomeShell();

    const week = await screen.findByRole("region", { name: "Your week" });
    const link = await within(within(week).getByRole("article", { name: "Weekly Add" })).findByRole("button", {
      name: "Open Weekly Add"
    });
    await waitFor(() => {
      expect(link.getAttribute("aria-disabled")).toBe("false");
    });
    // From the Standing card's link, Tab goes next to Weekly Add's.
    within(week).getByRole("link", { name: "League table" }).focus();
    await user.tab();
    expect(document.activeElement).toBe(link);

    await user.keyboard("{Enter}");

    expect(window.open).toHaveBeenCalledWith(
      "/window/seasons/season-1/weekly-add?week=3",
      "psl-weekly-add",
      expect.any(String)
    );
  });

  // AID-716: a status that fails to load leaves the link shut and says so, with no server detail.
  it("keeps the Weekly Add card's link shut and says so when its status fails to load", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true, weeklySubmission: "error" });
    const user = userEvent.setup();

    renderHomeShell();

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    expect(await within(weeklyAdd).findByText("Weekly Add status is unavailable.")).toBeTruthy();
    const link = within(weeklyAdd).getByRole("button", { name: "Open Weekly Add" });
    expect(link.getAttribute("aria-disabled")).toBe("true");
    expect(cascadedValue(link, "color")).toBe("var(--text-disabled)");
    expect(weeklyAdd.textContent).not.toContain("Internal weekly add trace");
    await user.click(link);
    link.focus();
    await user.keyboard("{Enter}");
    expect(window.open).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Weekly Add" })).toBeNull();
  });

  it("opens Weekly Add for this week in its own window, with the season workspace's rules", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true });
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    const user = userEvent.setup();

    renderHomeShell();

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    const button = await within(weeklyAdd).findByRole("button", { name: "Open Weekly Add" });
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(button);

    expect(window.open).toHaveBeenCalledWith(
      "/window/seasons/season-1/weekly-add?week=3",
      "psl-weekly-add",
      expect.any(String)
    );
  });

  // A locked week opens read-only (#527), from Home as from the season workspace.
  it("opens Weekly Add, with no note, when only a locked week is left", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, lockedWeeks: [3], openWeeks: [], pinToday: true });
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    const user = userEvent.setup();

    renderHomeShell();

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    const button = await within(weeklyAdd).findByRole("button", { name: "Open Weekly Add" });
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("false");
    });
    expect(button.getAttribute("aria-describedby")).toBeNull();
    await user.click(button);

    expect(window.open).toHaveBeenCalledWith(
      "/window/seasons/season-1/weekly-add?week=3",
      "psl-weekly-add",
      expect.any(String)
    );
  });

  it("keeps Weekly Add shut and says why when no week is open, as the season workspace does", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, openWeeks: [], pinToday: true });
    const user = userEvent.setup();

    renderHomeShell();

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    const note = await within(weeklyAdd).findByText(/^No Weekly Add is open\./);
    const button = within(weeklyAdd).getByRole("button", { name: "Open Weekly Add" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    // The card links' disabled look, and the note in the card's small help text under the link (#783).
    expect(cascadedValue(button, "color")).toBe("var(--text-disabled)");
    expect(cascadedValue(button, "cursor")).toBe("default");
    expect(button.getAttribute("aria-describedby")).toBe(note.id);
    expect(note.classList.contains("help")).toBe(true);
    expect(button.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(button);
    expect(window.open).not.toHaveBeenCalled();
  });

  it("says when the initial pool opens under the Weekly Add link before the season starts", async () => {
    // The season starts Sun, Nov 29, 2026.
    mockHome({ currentSeason: HOME_PLAYER_SEASON, openWeeks: [], pinToday: new Date("2026-11-25T17:00:00Z") });

    renderHomeShell();

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    const note = await within(weeklyAdd).findByText("Initial pool opens Sun, Nov 29, 2026");
    const button = within(weeklyAdd).getByRole("button", { name: "Open Weekly Add" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBe(note.id);
    expect(note.classList.contains("help")).toBe(true);
  });

  it.each([
    [
      "a disputed result",
      {
        result_summary: {
          status: "dispute",
          winner_user_id: null,
          player_one_game_wins: null,
          player_two_game_wins: null,
          display_text: "Dispute"
        }
      },
      "Disputed",
      "Open match"
    ],
    [
      "a win",
      {
        status: "completed",
        result_summary: {
          status: "confirmed",
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          display_text: "Planeswalker wins 2-1"
        }
      },
      "You won 2–1",
      "Open match"
    ],
    [
      "a loss",
      {
        status: "completed",
        result_summary: {
          status: "confirmed",
          winner_user_id: "user-2",
          player_one_game_wins: 0,
          player_two_game_wins: 2,
          display_text: "Troi wins 0-2"
        }
      },
      "Troi won 2–0",
      "Open match"
    ]
  ])("shows this week's match with %s and its next step", async (_case, weekThreeMatch, status, step) => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true, schedule: () => homeScheduleResponse(weekThreeMatch) });

    renderHomeShell();

    const match = await screen.findByRole("article", { name: "Your match" });
    expect(await within(match).findByText("vs Troi")).toBeTruthy();
    expect(within(match).getByText(status)).toBeTruthy();
    expect(within(match).getByRole("link", { name: step }).getAttribute("href")).toBe(
      "/seasons/season-1/matches/match-3"
    );
  });

  // R1: a result can be entered only once the agreed start has passed, as on the match page (#735).
  it.each([
    ["later this week", "2026-12-18T01:00:00Z", "2026-12-17", "Thu, Dec 17, 8:00 PM EST", "Open match", false],
    ["at its start", "2026-12-15T17:00:00Z", "2026-12-15", "Tue, Dec 15, 12:00 PM EST", "Enter the result", true],
    ["already past", "2026-12-14T01:00:00Z", "2026-12-13", "Sun, Dec 13, 8:00 PM EST", "Enter the result", true]
  ])(
    "shows a match agreed for %s with its time, and Enter the result only from its start",
    async (_when, agreedAt, agreedDate, status, step, isDue) => {
      mockHome({
        currentSeason: HOME_PLAYER_SEASON,
        pinToday: true,
        schedule: () => homeScheduleResponse({ agreed_match_time_at: agreedAt, agreed_match_date: agreedDate })
      });

      renderHomeShell();

      const match = await screen.findByRole("article", { name: "Your match" });
      expect(await within(match).findByText(status)).toBeTruthy();
      expect(within(match).getByRole("link", { name: step }).getAttribute("href")).toBe(
        "/seasons/season-1/matches/match-3"
      );
      expect(within(match).queryByRole("link", { name: step === "Open match" ? "Enter the result" : "Open match" })).toBeNull();
      expect(match.classList.contains("psl-home-week-card-hot")).toBe(isDue);
    }
  );

  it("offers Enter the result once a date agreed without a time begins, at New York midnight, without a reload", async () => {
    // Half a second before Wed, Dec 16 begins in New York.
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      pinToday: new Date("2026-12-16T04:59:59.500Z"),
      schedule: () => homeScheduleResponse({ agreed_match_date: "2026-12-16" })
    });

    renderHomeShell();

    const match = await screen.findByRole("article", { name: "Your match" });
    expect(await within(match).findByText(/^Wed, Dec 16\b/)).toBeTruthy();
    expect(within(match).getByRole("link", { name: "Open match" })).toBeTruthy();
    expect(within(match).queryByRole("link", { name: "Enter the result" })).toBeNull();

    vi.setSystemTime(new Date("2026-12-16T05:00:00.000Z"));

    expect(await within(match).findByRole("link", { name: "Enter the result" }, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByRole("article", { name: "Your match" })).toBe(match);
  });

  // R2: the schedule doesn't say who entered a result; the result the match page reads does (#741 frame 3).
  it.each([
    ["the player who entered it", "user-1", "Waiting for Troi", "Open match", false],
    ["the player who answers it", "user-2", "Troi entered a result", "Confirm or dispute", true]
  ])("shows an entered result to %s with their next step", async (_who, entrantId, status, step, isDue) => {
    const fetchMock = mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      matchResult: () => homeMatchResultResponse(entrantId),
      pinToday: true,
      schedule: () => homeScheduleResponse(HOME_ENTERED_SUMMARY)
    });

    renderHomeShell();

    const match = await screen.findByRole("article", { name: "Your match" });
    expect(await within(match).findByText(status)).toBeTruthy();
    expect(within(match).getByRole("link", { name: step }).getAttribute("href")).toBe(
      "/seasons/season-1/matches/match-3"
    );
    expect(match.classList.contains("psl-home-week-card-hot")).toBe(isDue);
    // Only this week's entered match is read.
    expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/result")).map(([input]) => String(input))).toEqual([
      "/api/v1/seasons/season-1/matches/match-3/result"
    ]);
  });

  it("keeps a neutral Awaiting confirmation when the entered result can't be read", async () => {
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      matchResult: () => jsonResponse({ detail: "Internal result trace" }, { status: 500 }),
      pinToday: true,
      schedule: () => homeScheduleResponse(HOME_ENTERED_SUMMARY)
    });

    renderHomeShell();

    const match = await screen.findByRole("article", { name: "Your match" });
    expect(await within(match).findByText("Awaiting confirmation")).toBeTruthy();
    expect(within(match).getByRole("link", { name: "Open match" })).toBeTruthy();
    expect(match.classList.contains("psl-home-week-card-hot")).toBe(false);
    expect(match.textContent).not.toContain("Internal result trace");
  });

  // The entry was withdrawn after the schedule loaded: the result read answers no result (#740).
  it("keeps a neutral Awaiting confirmation when the entered result is gone, as when it can't be read", async () => {
    const unhandled: unknown[] = [];
    const recordUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", recordUnhandled);
    try {
      const fetchMock = mockHome({
        currentSeason: HOME_PLAYER_SEASON,
        matchResult: () => jsonResponse({ locked_reason: null, result: null }),
        pinToday: true,
        schedule: () => homeScheduleResponse(HOME_ENTERED_SUMMARY)
      });

      renderHomeShell();

      const match = await screen.findByRole("article", { name: "Your match" });
      await waitFor(() =>
        expect(fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/result"))).toHaveLength(1)
      );
      // Lets the read's answer land, and any error it throws surface.
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(within(match).getByText("Awaiting confirmation")).toBeTruthy();
      expect(within(match).getByRole("link", { name: "Open match" })).toBeTruthy();
      expect(within(match).queryByRole("link", { name: "Confirm or dispute" })).toBeNull();
      expect(match.classList.contains("psl-home-week-card-hot")).toBe(false);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", recordUnhandled);
    }
  });

  it("shows the settled result when the entry is confirmed while Home reads it", async () => {
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      matchResult: () =>
        homeMatchResultResponse("user-2", {
          status: "confirmed",
          winner_user_id: "user-1",
          player_one_game_wins: 2,
          player_two_game_wins: 1,
          auto_confirm_at: null
        }),
      pinToday: true,
      schedule: () => homeScheduleResponse(HOME_ENTERED_SUMMARY)
    });

    renderHomeShell();

    const match = await screen.findByRole("article", { name: "Your match" });
    expect(await within(match).findByText("You won 2–1")).toBeTruthy();
    expect(within(match).getByRole("link", { name: "Open match" })).toBeTruthy();
    expect(within(match).queryByText("Troi entered a result")).toBeNull();
    expect(within(match).queryByRole("link", { name: "Confirm or dispute" })).toBeNull();
  });

  // R3: once the regular season is over, Home shows the playoffs, never the last regular match; after the playoff
  // window with no published bracket (none, or a draft), no match at all (AID-660).
  it.each([
    [
      "an assigned playoff match",
      "playoffs",
      homePlayoffBracket([
        homePlayoffMatch({ match_id: "match-p1", player_one_user_id: "user-1", player_two_user_id: "user-3" })
      ]),
      "Playoffs · Semifinal 1",
      ["vs Worf", "Semifinal 1", "Time not set"],
      { name: "Agree a time", href: "/seasons/season-1/matches/match-p1" }
    ],
    [
      "a bracket slot still waiting for its opponent",
      "playoffs",
      homePlayoffBracket([
        homePlayoffMatch({
          match_id: "match-p1",
          player_one_user_id: "user-1",
          player_two_user_id: "user-3",
          winner_user_id: "user-1",
          loser_user_id: "user-3",
          result_status: "confirmed"
        }),
        homePlayoffMatch({
          round_number: 2,
          match_number: 3,
          label: "Championship",
          bracket_stage: "championship",
          player_one_user_id: "user-1"
        })
      ]),
      "Playoffs · Championship",
      ["Waiting for your opponent", "Championship"],
      null
    ],
    ["no published bracket yet", "playoffs", null, "Playoffs", ["Waiting for the playoff bracket"], null],
    ["the playoff window over with no published bracket", "archive_ready", null, "Season over", ["No match to play"], null],
    ["an overdue archive with no published bracket", "archive_overdue", null, "Season over", ["No match to play"], null],
    // A bracket published late still wins over the phase (AID-661).
    [
      "a playoff match from a bracket published after the window",
      "archive_ready",
      homePlayoffBracket([
        homePlayoffMatch({ match_id: "match-p1", player_one_user_id: "user-1", player_two_user_id: "user-3" })
      ]),
      "Playoffs · Semifinal 1",
      ["vs Worf", "Semifinal 1", "Time not set"],
      { name: "Agree a time", href: "/seasons/season-1/matches/match-p1" }
    ]
  ])("shows %s (%s), not the last regular match", async (_case, phase, bracket, band, card, link) => {
    mockHome({
      bracket,
      currentSeason: HOME_PLAYER_SEASON,
      phase,
      pinToday: true,
      // Week 3 against Troi is over; the regular schedule's roster names the playoff opponent.
      schedule: () =>
        homeScheduleResponse(
          {
            status: "completed",
            result_summary: {
              status: "confirmed",
              winner_user_id: "user-1",
              player_one_game_wins: 2,
              player_two_game_wins: 0,
              display_text: "Planeswalker wins 2-0"
            }
          },
          [homeSchedulePlayer("user-1", "Planeswalker"), homeSchedulePlayer("user-2", "Troi"), homeSchedulePlayer("user-3", "Worf")]
        )
    });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "Season 4" });
    expect(await within(season).findByText(band)).toBeTruthy();
    expect(season.querySelector(".psl-home-band-detail")?.textContent).toBe(band);
    expect(season.textContent).not.toMatch(/Regular season|Week 3/);
    // A season whose play is over isn't called Active, though the profile still gives the player a record.
    expect(season.querySelector(".psl-home-band-chip")?.textContent ?? null).toBe(band === "Season over" ? null : "Active");
    const match = screen.getByRole("article", { name: "Your match" });
    for (const text of card) {
      expect(await within(match).findByText(text)).toBeTruthy();
    }
    expect(match.textContent).not.toMatch(/Troi|Week 3|won/);
    expect(
      Array.from(match.querySelectorAll("a"), (anchor) => ({ name: anchor.textContent?.replace(" ›", ""), href: anchor.getAttribute("href") }))
    ).toEqual(link ? [link] : []);
  });

  // R4: the packs left follow a Weekly Add saved in its window or in the page, without a reload.
  it("updates the packs left after a Weekly Add saved in its own window, and not for another season's", async () => {
    let packsRemaining = "2 packs (30 cards) left of 15";
    const fetchMock = mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      pinToday: true,
      profile: () => profileResponse({ currentSeason: { ...HOME_PLAYER_SEASON, packs_remaining: packsRemaining } })
    });
    const profileLoads = () =>
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/profile/me").length;
    const weeklyAddWindow = new BroadcastChannel("psl");
    onTestFinished(() => weeklyAddWindow.close());

    renderHomeShell();

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    expect(within(weeklyAdd).getByText("2 packs left")).toBeTruthy();
    await within(weeklyAdd).findByRole("button", { name: "Open Weekly Add" });
    const loadsBefore = profileLoads();

    packsRemaining = "1 pack (15 cards) left of 15";
    weeklyAddWindow.postMessage({ deckIds: [], from: "weekly-add-window", seasonId: "season-2", type: "season-pool-changed" });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    });
    expect(profileLoads()).toBe(loadsBefore);
    expect(within(weeklyAdd).getByText("2 packs left")).toBeTruthy();

    weeklyAddWindow.postMessage({ deckIds: [], from: "weekly-add-window", seasonId: "season-1", type: "season-pool-changed" });

    expect(await within(weeklyAdd).findByText("1 pack left")).toBeTruthy();
    expect(screen.getByRole("article", { name: "Weekly Add" })).toBe(weeklyAdd);
    expect(screen.queryByText("Loading your season…")).toBeNull();
  });

  it("updates the packs left after a Weekly Add saved in the page when the browser blocks its window", async () => {
    let packsRemaining = "2 packs (30 cards) left of 15";
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      pinToday: true,
      profile: () => profileResponse({ currentSeason: { ...HOME_PLAYER_SEASON, packs_remaining: packsRemaining } })
    });
    const user = userEvent.setup();

    renderHomeShell();

    const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
    const button = await within(weeklyAdd).findByRole("button", { name: "Open Weekly Add" });
    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).toBe("false");
    });
    await user.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
    expect(within(dialog).getByText("Your browser blocked the window, so it's shown here.")).toBeTruthy();

    packsRemaining = "1 pack (15 cards) left of 15";
    await user.click(await within(dialog).findByRole("button", { name: /^Save Weekly Add · / }));
    await confirmStep(user, "Save Weekly Add");

    expect(await within(weeklyAdd).findByText("1 pack left")).toBeTruthy();
    expect(screen.getByRole("article", { name: "Weekly Add" })).toBe(weeklyAdd);
  });

  // R5: All notifications opens Profile's Notifications view, with every unread one, in one click.
  it("opens Profile's Notifications view from All notifications, without a second click", async () => {
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      notifications: [
        homeNotification(4, "Troi set your Week 3 match time", "2026-12-15T15:00:00Z"),
        homeNotification(3, "Season 4 rules were updated", "2026-12-12T15:00:00Z"),
        homeNotification(2, "Worf confirmed your Week 2 result", "2026-12-11T15:00:00Z"),
        homeNotification(1, "Season 4 settings changed", "2026-12-10T15:00:00Z")
      ],
      pinToday: true
    });
    const user = userEvent.setup();

    renderHomeShell();

    const notifications = await screen.findByRole("article", { name: "Notifications" });
    await user.click(within(notifications).getByRole("link", { name: "All notifications" }));

    // All four unread, the one Home's three-line preview leaves out too, each named by its season and kind.
    const panel = await screen.findByRole("tabpanel", { name: "Notifications" });
    expect(await within(panel).findAllByRole("button", { name: /\bSeason 4\b/ })).toHaveLength(4);
  });

  it("says the notifications aren't available when they fail to load, not an empty list", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, notifications: "error", pinToday: true });

    renderHomeShell();

    const notifications = await screen.findByRole("article", { name: "Notifications" });
    expect(await within(notifications).findByText("Not available")).toBeTruthy();
    expect(within(notifications).queryByText("No unread notifications.")).toBeNull();
    expect(notifications.textContent).not.toContain("Internal notification trace");
    expect(within(notifications).getByRole("link", { name: "All notifications" })).toBeTruthy();
  });

  it("says Bye this week on a bye week, with no match to open", async () => {
    mockHome({
      currentSeason: { ...HOME_PLAYER_SEASON, has_bye: true },
      pinToday: true,
      schedule: () =>
        homeScheduleResponse({
          is_bye: true,
          player_one: null,
          player_two: null,
          bye_player: homeSchedulePlayer("user-1", "Planeswalker")
        })
    });

    renderHomeShell();

    const match = await screen.findByRole("article", { name: "Your match" });
    expect(await within(match).findByText("Bye this week")).toBeTruthy();
    expect(within(match).getByText("No match in Week 3")).toBeTruthy();
    expect(within(match).queryByRole("link")).toBeNull();
  });

  // #744: the eyebrow matches the state. A player gets an upcoming season only when they joined it; an admin gets
  // the next one whether or not they are in it (AID-655). With no season running, both see it as the Upcoming season,
  // facts and all (frame 3, #791 D-228).
  it.each([
    ["a player", ["member"]],
    ["an admin", ["member", "admin"]]
  ])("shows %s an upcoming season's start, set, deck size and player limit, with View season and no Your week", async (_who, roles) => {
    mockHome({
      pinToday: true,
      roles,
      currentSeason: {
        state: "upcoming",
        season_id: "season-2",
        season_name: "Season 5",
        allowed_set: { id: "set-2", code: "fdn", name: "Foundations" },
        allowed_set_display: "Foundations (FDN)",
        start_date: "2027-01-31",
        deck_size: 40,
        participant_limit: 12
      }
    });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "Season 5" });
    expect(season.querySelector(".psl-home-band-eyebrow")?.textContent).toBe("Upcoming season");
    expect(within(season).getByText("Starts Sun, Jan 31")).toBeTruthy();
    expect(
      Array.from(season.querySelectorAll("dt"), (term) => [term.textContent, term.nextElementSibling?.textContent])
    ).toEqual([
      ["Set", "Foundations (FDN)"],
      ["Deck size", "40"],
      ["Player limit", "12"]
    ]);
    expect(within(season).getByRole("link", { name: "View season" }).getAttribute("href")).toBe("/seasons/season-2");
    expect(screen.queryByText("Current season")).toBeNull();
    expect(screen.queryByRole("region", { name: "Your week" })).toBeNull();
  });

  // Frame 3's "Playing next season, not this one" (#743): the season that runs meanwhile is named, and the facts wait for
  // the Upcoming season (#791, D-228).
  it("shows a player in only the next season their next season, the one running now, and no facts", async () => {
    mockHome({
      pinToday: true,
      currentSeason: {
        state: "upcoming",
        season_id: "season-2",
        season_name: "Season 5",
        allowed_set: { id: "set-2", code: "fdn", name: "Foundations" },
        allowed_set_display: "Foundations (FDN)",
        start_date: "2027-01-31",
        deck_size: 40,
        participant_limit: 12,
        running_season_name: "Season 4"
      }
    });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "Season 5" });
    expect(season.querySelector(".psl-home-band-eyebrow")?.textContent).toBe("Your next season");
    expect(season.querySelector(".psl-home-band-detail")?.textContent).toBe("Starts Sun, Jan 31 · Season 4 is running now");
    expect(season.querySelector("dl")).toBeNull();
    expect(season.querySelector(".psl-home-band")?.classList.contains("psl-home-band-upcoming")).toBe(true);
    expect(within(season).getByRole("link", { name: "View season" }).getAttribute("href")).toBe("/seasons/season-2");
    expect(screen.queryByRole("region", { name: "Your week" })).toBeNull();
  });

  // #744: no "Current season" title, and no bare server message.
  it.each([
    ["none", { state: "none", season_id: null, season_name: null, message: "No active season" }],
    ["not_participating", { state: "not_participating", season_id: null, season_name: null, message: "Not participating." }]
  ])("tells a player in no season they aren't in one, and keeps the tiles: %s", async (_state, currentSeason) => {
    mockHome({ currentSeason });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "You're not in a season right now" });
    expect(within(season).getByText("When a commissioner invites you, the invite shows in your notifications.")).toBeTruthy();
    expect(within(season).queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Current season/)).toBeNull();
    expect(screen.queryByText(/No active season|Not participating/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Your week" })).toBeNull();
    expect(homeTileTitles()).toEqual(["Profile", "Vault / Deck Builder"]);
  });

  it("tells an admin who isn't playing the current season so, with Continue season and no Your week", async () => {
    mockHome({
      currentSeason: {
        state: "current",
        season_id: "season-1",
        season_name: "Season 4",
        allowed_set: { id: "set-1", code: "trk", name: "Star Trek" },
        start_date: "2026-11-29",
        deck_size: 40,
        participant_limit: 9,
        message: "Admin access."
      },
      permissions: ["user_management.read"],
      pinToday: true
    });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "Season 4" });
    expect(within(season).getByText("Current season")).toBeTruthy();
    expect(await within(season).findByText("Week 3 of 9 · You're not playing; you can view it as an admin")).toBeTruthy();
    expect(within(season).getByRole("link", { name: "Continue season" }).getAttribute("href")).toBe("/seasons/season-1");
    expect(screen.queryByText("Admin access.")).toBeNull();
    expect(screen.queryByRole("region", { name: "Your week" })).toBeNull();
  });

  // #744: loading keeps its status role.
  it("says Loading your season… to screen readers while the profile loads", async () => {
    let answerProfile: (response: Response) => void = () => undefined;
    const profileAnswer = new Promise<Response>((resolve) => {
      answerProfile = resolve;
    });
    // The menu and the page both load the profile, and a body reads only once.
    mockHome({ currentSeason: HOME_PLAYER_SEASON, profile: () => profileAnswer.then((response) => response.clone()) });

    renderHomeShell();

    const loading = await screen.findByText("Loading your season…");
    expect(loading.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole("region", { name: "Season 4" })).toBeNull();

    await act(async () => {
      answerProfile(profileResponse({ currentSeason: HOME_PLAYER_SEASON }));
    });

    expect(await screen.findByRole("region", { name: "Season 4" })).toBeTruthy();
    expect(screen.queryByText("Loading your season…")).toBeNull();
  });

  // #744: an error says so plainly, stays an alert, and Try again loads the profile again.
  it("says We couldn't load your season. with Try again, which loads the profile again", async () => {
    let profileFails = true;
    const fetchMock = mockHome({
      profile: () =>
        profileFails
          ? jsonResponse({ detail: "Internal profile trace" }, { status: 500 })
          : profileResponse({ currentSeason: HOME_PLAYER_SEASON })
    });
    const user = userEvent.setup();

    renderHomeShell();

    const message = await screen.findByText("We couldn't load your season.");
    const alert = message.closest('[role="alert"]') as HTMLElement;
    expect(alert).not.toBeNull();
    expect(alert.textContent).not.toContain("Internal profile trace");
    expect(screen.queryByText(/Try again later/)).toBeNull();
    const profileLoads = () =>
      fetchMock.mock.calls.filter(([input]) => String(input) === "/api/v1/profile/me").length;
    const loadsBefore = profileLoads();

    profileFails = false;
    await user.click(within(alert).getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("region", { name: "Season 4" })).toBeTruthy();
    expect(profileLoads()).toBeGreaterThan(loadsBefore);
    expect(screen.queryByText("We couldn't load your season.")).toBeNull();
  });

  // #943: Home loads again in place when the player comes back to the tab.
  describe("back to the tab (#943)", () => {
    // A reload after a return can take longer than Testing Library's 1 s default on a CI runner.
    const RELOAD_WAIT = { timeout: 3_000 };
    const UNREAD_URL = "/api/v1/seasons/notifications?status=unread&limit=25&offset=0";

    function unreadResponse(count: number): Response {
      return jsonResponse({
        items: Array.from({ length: count }, (_, index) =>
          homeNotification(index + 1, `Notice ${index + 1}`, "2026-12-15T15:00:00Z")
        ),
        pagination: { limit: 25, offset: 0, has_more: false }
      });
    }

    // A player in no season whose unread notifications answer as the test says.
    function mockUnread(answer: () => Response | Promise<Response>) {
      const baseFetch = mockHome({ currentSeason: NO_SEASON });
      const answers = { unread: answer };
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input) === UNREAD_URL ? answers.unread() : baseFetch(input, init)
      );
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      return { answers, unreadLoads: () => fetchMock.mock.calls.filter(([input]) => String(input) === UNREAD_URL).length };
    }

    const profileTile = () =>
      within(screen.getByRole("navigation", { name: "League destinations" })).getByRole("link", { name: /^Profile\b/ });

    function showTab() {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }

    function focusTab() {
      act(() => {
        window.dispatchEvent(new Event("focus"));
      });
    }

    it("shows the new unread count on the Profile tile after the return", async () => {
      const { answers, unreadLoads } = mockUnread(() => unreadResponse(0));

      renderHomeShell();
      await screen.findByRole("navigation", { name: "League destinations" });
      await waitFor(() => expect(unreadLoads()).toBe(1));
      await act(async () => undefined);
      expect(profileTile().textContent).not.toContain("unread");

      answers.unread = () => unreadResponse(2);
      focusTab();
      showTab();

      await waitFor(() => expect(profileTile().textContent).toContain("2 unread"), RELOAD_WAIT);

      // Control: a fresh load shows the same answer.
      cleanup();
      renderHomeShell();
      await screen.findByRole("navigation", { name: "League destinations" });
      await waitFor(() => expect(profileTile().textContent).toContain("2 unread"));
    });

    it("shows only the newest unread count when an older reload answers last", async () => {
      const { answers, unreadLoads } = mockUnread(() => unreadResponse(0));

      renderHomeShell();
      await screen.findByRole("navigation", { name: "League destinations" });
      await waitFor(() => expect(unreadLoads()).toBe(1));

      const held: Array<() => void> = [];
      answers.unread = () => new Promise<Response>((resolve) => held.push(() => resolve(unreadResponse(1))));
      focusTab();
      await waitFor(() => expect(held).toHaveLength(1), RELOAD_WAIT);
      answers.unread = () => unreadResponse(2);
      focusTab();
      await waitFor(() => expect(profileTile().textContent).toContain("2 unread"), RELOAD_WAIT);

      await act(async () => held.forEach((answer) => answer()));
      expect(profileTile().textContent).toContain("2 unread");
    });

    it("keeps the season band while the profile loads again, then shows the new standing", async () => {
      const held: Array<() => void> = [];
      const answers = {
        profile: () => profileResponse({ currentSeason: HOME_PLAYER_SEASON })
      } as { profile: () => Response | Promise<Response> };
      mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true, profile: () => answers.profile() });

      renderHomeShell();
      const band = await screen.findByRole("region", { name: "Season 4" });
      expect(await within(band).findByText("Regular season · Week 3 of 9 · Sun, Dec 13 – Sat, Dec 19")).toBeTruthy();
      const standing = () =>
        within(screen.getByRole("region", { name: "Your week" })).getByRole("article", { name: "Standing" });
      expect(within(standing()).getByText("3rd")).toBeTruthy();

      answers.profile = () =>
        new Promise<Response>((resolve) =>
          held.push(() =>
            resolve(profileResponse({ currentSeason: { ...HOME_PLAYER_SEASON, current_standing: "2nd of 9" } }))
          )
        );
      focusTab();
      showTab();
      await waitFor(() => expect(held.length).toBeGreaterThan(0), RELOAD_WAIT);

      // The page stays as it was while the reload is out: no loading lines in place of the band.
      expect(screen.queryByText("Loading your season…")).toBeNull();
      expect(screen.getByRole("region", { name: "Season 4" })).toBe(band);
      expect(within(band).getByText("Regular season · Week 3 of 9 · Sun, Dec 13 – Sat, Dec 19")).toBeTruthy();

      await act(async () => held.forEach((answer) => answer()));
      await waitFor(() => expect(within(standing()).getByText("2nd")).toBeTruthy(), RELOAD_WAIT);
      expect(screen.getByRole("region", { name: "Season 4" })).toBe(band);
    });

    // Season 5 (season-2), the current season a reload can move Home to.
    const SEASON_FIVE = { ...HOME_PLAYER_SEASON, season_id: "season-2", season_name: "Season 5" };

    // Home for a Season 4 player. The profile answers as `answers.profile` says; `answers.hold` can hold back any
    // request; Season 5's other requests answer as Season 4's do. Every request is listed as "METHOD url".
    function mockSeasons(options: Parameters<typeof mockHome>[0] = {}) {
      const answers: {
        hold: (method: string, url: string) => Promise<Response> | undefined;
        profile: () => Response | Promise<Response>;
      } = {
        hold: () => undefined,
        profile: () => profileResponse({ currentSeason: HOME_PLAYER_SEASON })
      };
      const baseFetch = mockHome({
        currentSeason: HOME_PLAYER_SEASON,
        pinToday: true,
        ...options,
        profile: () => answers.profile()
      });
      const requests: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        requests.push(`${method} ${url}`);
        return answers.hold(method, url) ?? baseFetch(url.replace("/seasons/season-2", "/seasons/season-1"), init);
      }) as unknown as typeof fetch;
      return { answers, requests };
    }

    // A promise the test answers later, with the answers it holds.
    function holdAnswer(held: Array<() => void>, answer: () => Response): Promise<Response> {
      return new Promise<Response>((resolve) => held.push(() => resolve(answer())));
    }

    it("keeps an open Weekly Add with unsaved picks on its season when the reload moves Home to another one", async () => {
      const card = {
        id: "card-spock",
        name: "Spock",
        set: { id: "set-1", code: "trk", name: "Star Trek", released_at: null },
        collector_number: "1",
        rarity: "common",
        mana_cost: "{U}",
        cmc: "1",
        type_line: "Creature",
        oracle_text: null,
        power: null,
        toughness: null,
        colors: ["U"],
        color_identity: ["U"],
        keywords: [],
        layout: "normal",
        image_uris: null,
        finishes: ["nonfoil"]
      };
      const { answers, requests } = mockSeasons();
      // Season 4's Week 3 holds one saved Spock.
      answers.hold = (method, url) => {
        if (method === "GET" && url === "/api/v1/seasons/season-1/card-pool/weekly-submission?week_number=3") {
          const body = homeWeeklySubmissionBody(3, [3], []) as { submission: Record<string, unknown> };
          return Promise.resolve(
            jsonResponse({ submission: { ...body.submission, items: [{ card, finish: "nonfoil", quantity: 1 }] } })
          );
        }
        return undefined;
      };
      const user = userEvent.setup();

      renderHomeShell();
      const button = await within(await screen.findByRole("article", { name: "Weekly Add" })).findByRole("button", {
        name: "Open Weekly Add"
      });
      await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("false"));
      await user.click(button);
      // The browser blocks the window in these tests, so the Weekly Add opens in the page.
      const dialog = await screen.findByRole("dialog", { name: "Weekly Add" });
      const week = within(dialog).getByRole("combobox", { name: "Week" }) as HTMLSelectElement;
      const shownWeek = week.value;
      const picks = await within(dialog).findByRole("list", { name: "Weekly Add picks" });
      await user.click(within(picks).getByRole("button", { name: "Add one Spock" }));
      expect(within(dialog).getByText(/^2 cards · /)).toBeTruthy();

      // Meanwhile Season 4 ended for this player and Season 5 is the current one.
      answers.profile = () => profileResponse({ currentSeason: SEASON_FIVE });
      focusTab();
      expect(await screen.findByRole("region", { name: "Season 5" }, RELOAD_WAIT)).toBeTruthy();
      await act(async () => undefined);

      // The Weekly Add stays open on Season 4, on its week, with the unsaved pick.
      expect(screen.getByRole("dialog", { name: "Weekly Add" })).toBe(dialog);
      expect(week.value).toBe(shownWeek);
      expect(within(dialog).getByText(/^2 cards · /)).toBeTruthy();
      expect(requests.filter((request) => request.includes("/seasons/season-2/card-pool/"))).toEqual([]);

      // Its save goes to Season 4, never to Season 5.
      await user.click(within(dialog).getByRole("button", { name: /^Save Weekly Add · / }));
      await confirmStep(user, "Save Weekly Add");
      await waitFor(() =>
        expect(requests).toContain("PUT /api/v1/seasons/season-1/card-pool/weekly-submission")
      );
      expect(requests.filter((request) => request.startsWith("PUT") && request.includes("season-2"))).toEqual([]);
    });

    it("reads an entered result again after the return, and shows only the newest answer", async () => {
      const held: Array<() => void> = [];
      const answers = { result: (): Response | Promise<Response> => homeMatchResultResponse("user-1") };
      mockHome({
        currentSeason: HOME_PLAYER_SEASON,
        matchResult: () => answers.result(),
        pinToday: true,
        schedule: () => homeScheduleResponse(HOME_ENTERED_SUMMARY)
      });
      const card = () => screen.getByRole("article", { name: "Your match" });

      renderHomeShell();
      await screen.findByRole("article", { name: "Your match" });
      expect(await within(card()).findByText("Waiting for Troi")).toBeTruthy();

      // I withdrew my entry in another window and Troi entered one: the same match, still entered. An older read,
      // with my entry, answers last.
      answers.result = () => holdAnswer(held, () => homeMatchResultResponse("user-1"));
      focusTab();
      await waitFor(() => expect(held).toHaveLength(1), RELOAD_WAIT);
      answers.result = () => homeMatchResultResponse("user-2");
      focusTab();
      await waitFor(() => expect(within(card()).getByRole("link", { name: "Confirm or dispute" })).toBeTruthy(), RELOAD_WAIT);

      await act(async () => held.forEach((answer) => answer()));
      expect(within(card()).getByText("Troi entered a result")).toBeTruthy();
      expect(within(card()).getByRole("link", { name: "Confirm or dispute" })).toBeTruthy();
    });

    it("reads an entered result again after the return when the first read failed, and drops one it can't read", async () => {
      const held: Array<() => void> = [];
      const failed = () => jsonResponse({ detail: "Internal result trace" }, { status: 500 });
      const answers = { result: (): Response | Promise<Response> => failed() };
      mockHome({
        currentSeason: HOME_PLAYER_SEASON,
        matchResult: () => answers.result(),
        pinToday: true,
        schedule: () => homeScheduleResponse(HOME_ENTERED_SUMMARY)
      });
      const card = () => screen.getByRole("article", { name: "Your match" });

      renderHomeShell();
      await screen.findByRole("article", { name: "Your match" });
      expect(await within(card()).findByText("Awaiting confirmation")).toBeTruthy();

      answers.result = () => holdAnswer(held, () => homeMatchResultResponse("user-2"));
      focusTab();
      await waitFor(() => expect(held).toHaveLength(1), RELOAD_WAIT);
      await act(async () => held.forEach((answer) => answer()));
      expect(await within(card()).findByRole("link", { name: "Confirm or dispute" }, RELOAD_WAIT)).toBeTruthy();

      // A read that fails after one that worked says no more than the schedule does.
      answers.result = failed;
      focusTab();
      expect(await within(card()).findByText("Awaiting confirmation", undefined, RELOAD_WAIT)).toBeTruthy();
      expect(within(card()).queryByRole("link", { name: "Confirm or dispute" })).toBeNull();
    });

    it("keeps the packs a Weekly Add save showed when the return's older profile answers last", async () => {
      let packsRemaining = "2 packs (30 cards) left of 15";
      const held: Array<() => void> = [];
      const answers = {
        profile: (): Response | Promise<Response> =>
          profileResponse({ currentSeason: { ...HOME_PLAYER_SEASON, packs_remaining: packsRemaining } })
      };
      mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true, profile: () => answers.profile() });
      const weeklyAddWindow = new BroadcastChannel("psl");
      onTestFinished(() => weeklyAddWindow.close());

      renderHomeShell();
      const weeklyAdd = await screen.findByRole("article", { name: "Weekly Add" });
      expect(within(weeklyAdd).getByText("2 packs left")).toBeTruthy();
      await within(weeklyAdd).findByRole("button", { name: "Open Weekly Add" });

      // The return's profile read, from before the save, is held.
      answers.profile = () =>
        holdAnswer(held, () =>
          profileResponse({ currentSeason: { ...HOME_PLAYER_SEASON, packs_remaining: "2 packs (30 cards) left of 15" } })
        );
      focusTab();
      await waitFor(() => expect(held).toHaveLength(1), RELOAD_WAIT);

      // A Weekly Add saved in its own window: the newer profile has one pack left.
      packsRemaining = "1 pack (15 cards) left of 15";
      answers.profile = () =>
        profileResponse({ currentSeason: { ...HOME_PLAYER_SEASON, packs_remaining: packsRemaining } });
      weeklyAddWindow.postMessage({ deckIds: [], from: "weekly-add-window", seasonId: "season-1", type: "season-pool-changed" });
      expect(await within(weeklyAdd).findByText("1 pack left", undefined, RELOAD_WAIT)).toBeTruthy();

      await act(async () => held.forEach((answer) => answer()));
      expect(within(weeklyAdd).getByText("1 pack left")).toBeTruthy();
    });

    it("never shows the last season's match under the new one while the new season's schedule loads", async () => {
      const held: Array<() => void> = [];
      const { answers, requests } = mockSeasons({
        matchResult: () => homeMatchResultResponse("user-1"),
        schedule: () => homeScheduleResponse(HOME_ENTERED_SUMMARY)
      });

      renderHomeShell();
      const match = await screen.findByRole("article", { name: "Your match" });
      expect(await within(match).findByText("Waiting for Troi")).toBeTruthy();

      answers.profile = () => profileResponse({ currentSeason: SEASON_FIVE });
      answers.hold = (method, url) =>
        method === "GET" && url === "/api/v1/seasons/season-2/schedule?view=published"
          ? holdAnswer(held, () => homeScheduleResponse(HOME_ENTERED_SUMMARY))
          : undefined;
      focusTab();
      expect(await screen.findByRole("region", { name: "Season 5" }, RELOAD_WAIT)).toBeTruthy();
      await waitFor(() => expect(held.length).toBeGreaterThan(0), RELOAD_WAIT);
      await act(async () => undefined);

      // Season 4's match never links or reads under Season 5.
      const yourMatch = screen.getByRole("article", { name: "Your match" });
      expect(Array.from(yourMatch.querySelectorAll("a"), (anchor) => anchor.getAttribute("href"))).toEqual([]);
      expect(within(yourMatch).getByText("Loading…")).toBeTruthy();
      expect(requests.filter((request) => request.includes("/seasons/season-2/matches/"))).toEqual([]);

      await act(async () => held.forEach((answer) => answer()));
      expect(
        await within(screen.getByRole("article", { name: "Your match" })).findByText("Waiting for Troi", undefined, RELOAD_WAIT)
      ).toBeTruthy();
    });

    it("moves the top bar's Season link with Home's season after the return, without opening the menu", async () => {
      const held: Array<() => void> = [];
      const { answers } = mockSeasons();
      const seasonLink = (name: string) =>
        within(screen.getByRole("navigation", { name: "Primary destinations" })).queryByRole("link", { name });

      renderHomeShell();
      expect(await screen.findByRole("region", { name: "Season 4" })).toBeTruthy();
      await waitFor(() => expect(seasonLink("Season: Season 4")).not.toBeNull());

      answers.profile = () => holdAnswer(held, () => profileResponse({ currentSeason: SEASON_FIVE }));
      focusTab();
      await waitFor(() => expect(held).toHaveLength(1), RELOAD_WAIT);
      // Both still agree while the reload is out.
      expect(screen.getByRole("region", { name: "Season 4" })).toBeTruthy();
      expect(seasonLink("Season: Season 4")).not.toBeNull();

      await act(async () => held.forEach((answer) => answer()));
      expect(await screen.findByRole("region", { name: "Season 5" }, RELOAD_WAIT)).toBeTruthy();
      await waitFor(() => expect(seasonLink("Season: Season 5")?.getAttribute("href")).toBe("/seasons/season-2"));
      expect(seasonLink("Season: Season 4")).toBeNull();
    });
  });
});

// #791: Home as its approved mockup, frames 1 to 4, 1:1 (D-215, D-216).
describe("Home as its mockup (#791)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("makes the hero's name Home's one h1, so the navbar's title there is not a heading (D-216)", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true });

    renderHomeShell();

    // While the session check runs, the navbar's title is the one h1 (#770); then Home's name takes over.
    const name = await waitFor(() => {
      const heading = screen.getByRole("heading", { level: 1, name: "Progressive Sealed League" });
      expect(heading.closest(".psl-home-hero")).not.toBeNull();
      return heading;
    });
    expect(browserCascadedValue(name, ["font-size", "font"])).toBe("1.625rem");
    expect(browserCascadedValue(name, ["font-weight", "font"])).toBe("700");
    expect(browserCascadedValue(name, "letter-spacing")).toBe("0.04em");
    expect(browserCascadedValue(name, ["margin", "margin-top"])).toBe("0");
    const navbar = screen.getByRole("navigation", { name: "main navigation" });
    expect(within(navbar).queryByRole("heading")).toBeNull();
    const title = navbar.querySelector(".psl-navbar-page-title");
    expect(title?.tagName).toBe("P");
    expect(title?.querySelector(".psl-navbar-title-long")?.textContent).toBe("Progressive Sealed League");
    expect(headingProblems()).toEqual([]);
  });

  it("draws the header, the gaps and the season band as frame 1", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "Season 4" });
    // 6: the week's first and last days with their weekdays.
    expect(await within(season).findByText("Regular season · Week 3 of 9 · Sun, Dec 13 – Sat, Dec 19")).toBeTruthy();
    // 2: the tagline in Cormorant at 19px, on the font's own line height.
    const tagline = document.querySelector(".psl-home-hero-tagline")!;
    expect(browserCascadedValue(tagline, ["font-family", "font"])).toBe("var(--psl-font-body)");
    expect(browserCascadedValue(tagline, ["font-size", "font"])).toBe("1.1875rem");
    expect(inheritedValue(tagline, "line-height")).toBe("normal");
    // The hero 6px down and 4px in, as the mockup's .hm-hero (flush on phones, as frame 4); its name and the band's
    // title on their fonts' own line heights at both sizes.
    const hero = document.querySelector(".psl-home-hero")!;
    expect(browserCascadedValue(hero, ["padding", "padding-top"])).toBe("0.375rem 0.25rem 0");
    expect(browserCascadedValue(hero, ["padding", "padding-top"], [], PHONE_VIEWPORT)).toBe("0");
    for (const viewport of [DESKTOP_VIEWPORT, PHONE_VIEWPORT]) {
      expect(inheritedValue(document.querySelector(".psl-home-hero-name")!, "line-height", viewport)).toBe("normal");
      expect(inheritedValue(season.querySelector(".psl-home-band-title")!, "line-height", viewport)).toBe("normal");
    }
    // 3: 16px between the header, the band and each section, and the mockup's 10px from a section's name to its cards
    // (12px between them on phones, as frame 4).
    expect(browserCascadedValue(document.querySelector(".psl-home-page")!, ["gap", "row-gap"])).toBe("1rem");
    expect(browserCascadedValue(document.querySelector(".psl-home-page")!, ["gap", "row-gap"], [], PHONE_VIEWPORT)).toBe(
      "0.75rem"
    );
    for (const section of document.querySelectorAll(".psl-home-season, .psl-home-week-section, .psl-home-destinations")) {
      expect(browserCascadedValue(section, ["gap", "row-gap"])).toBe("0.625rem");
    }
    // 4: Active right after the title block; the button takes the room that is left.
    const copy = season.querySelector(".psl-home-band-copy")!;
    expect(copy.nextElementSibling?.textContent).toBe("Active");
    expect(browserCascadedValue(copy, ["flex", "flex-grow"])).toBe("0 1 auto");
    // 5: the eyebrow, Cinzel 11.5px tracked .1em, in the mockup's gold.
    const eyebrow = season.querySelector(".psl-home-band-eyebrow")!;
    expect(browserCascadedValue(eyebrow, ["font-size", "font"])).toBe("0.71875rem");
    expect(browserCascadedValue(eyebrow, "letter-spacing")).toBe("0.1em");
    expect(browserCascadedValue(eyebrow, "color")).toBe("var(--accent-gold)");
    // 7: Continue season is the shared primary button at the band's 40px size, with its 1px gold border.
    const button = within(season).getByRole("link", { name: "Continue season" });
    expect(button.className).toBe("button is-primary is-medium psl-home-band-action");
    expect(browserCascadedValue(button, "min-block-size")).toBe("2.5rem");
    expect(browserCascadedValue(button, ["padding", "padding-left"])).toBe("0 1.125rem");
    expect(browserCascadedValue(button, ["font-size", "font"])).toBe("0.875rem");
    expect(browserCascadedValue(button, "letter-spacing")).toBe("0.03em");
    expect(browserCascadedValue(button, ["border-width", "border"])).toBe("1px");
    expect(browserCascadedValue(button, ["border-color", "border"])).toBe("var(--accent-gold)");
    expect(browserCascadedValue(button, ["margin-left", "margin"])).toBe("auto");
    // The arrow one plain space after the words, as the mockup's one "Continue season ›": the button's 7px flex gap
    // would part an arrow that is its own flex item.
    expect(Array.from(button.childNodes, (node) => node.textContent)).toEqual(["Continue season ›"]);
  });

  it("draws Your week as frame 1: labels with icons, see-through cards, card links, the gold badge and short times", async () => {
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      notifications: [
        homeNotification(4, "Troi set your Week 3 match time", "2026-12-15T15:00:00Z"),
        homeNotification(3, "Season 4 rules were updated", "2026-12-12T15:00:00Z"),
        homeNotification(2, "Worf confirmed your Week 2 result", "2026-12-11T15:00:00Z"),
        homeNotification(1, "Season 4 settings changed", "2026-12-10T15:00:00Z")
      ],
      pinToday: true
    });

    renderHomeShell();

    const week = await screen.findByRole("region", { name: "Your week" });
    const match = within(week).getByRole("article", { name: "Your match" });
    expect(await within(match).findByText("vs Troi")).toBeTruthy();
    const notifications = within(week).getByRole("article", { name: "Notifications" });
    expect(await within(notifications).findByText("4 unread notifications")).toBeTruthy();

    // 8: Your week and Go to in Cinzel regular at 13px.
    const sections = Array.from(document.querySelectorAll(".psl-home-section-label"));
    expect(sections.map((label) => label.textContent)).toEqual(["Your week", "Go to"]);
    for (const label of sections) {
      expect(browserCascadedValue(label, ["font-weight", "font"])).toBe("400");
      expect(browserCascadedValue(label, ["font-size", "font"])).toBe("0.8125rem");
    }
    // 9, 10: each card's label in Cinzel regular after its 16px gold icon.
    const cards = within(week).getAllByRole("article");
    expect(
      cards.map((card) => {
        const icon = card.querySelector(".psl-home-week-key > svg");
        return [icon?.getAttribute("aria-hidden"), icon?.getAttribute("width"), /lucide-([\w-]+)/.exec(icon?.getAttribute("class") ?? "")?.[1]];
      })
    ).toEqual([
      ["true", "16", "flag"],
      ["true", "16", "trophy"],
      ["true", "16", "layers"],
      ["true", "16", "bell"]
    ]);
    for (const card of cards) {
      expect(browserCascadedValue(card.querySelector(".psl-home-week-key h3")!, ["font-weight", "font"])).toBe("400");
      expect(browserCascadedValue(card.querySelector(".psl-home-week-key")!, "color")).toBe("var(--accent-gold)");
    }
    // 11: every card on the see-through panel fill; the card that wants the player's move fades from gold into it.
    expect(match.classList.contains("psl-home-week-card-hot")).toBe(true);
    expect(browserCascadedValue(match, ["background", "background-color"])).toBe(
      "linear-gradient(135deg, var(--psl-chip-gold-bg), var(--psl-panel-bg))"
    );
    for (const card of cards.slice(1)) {
      expect(browserCascadedValue(card, ["background", "background-color"])).toBe("var(--psl-panel-bg)");
    }
    // 12: "Agree a time ›" with its space, 4px under the card's text. The link keeps its 24px target (#684), and the
    // part past the mockup's 21px hangs into the card's padding, so the card keeps the mockup's height.
    const go = within(match).getByRole("link", { name: "Agree a time" });
    expect(go.textContent).toBe("Agree a time ›");
    expect(browserCascadedValue(go, "display")).toBe("block");
    expect(browserCascadedValue(go, ["padding-top", "padding"])).toBe("0.25rem");
    expect(browserCascadedValue(go, "min-height")).toBe("1.5rem");
    expect(browserCascadedValue(go, ["margin-bottom", "margin"])).toBe("-0.1875rem");
    // 13: the count in the mockup's gold with dark text (12.3:1), on the card and the Profile tile.
    const badges = Array.from(document.querySelectorAll(".psl-home-badge"));
    expect(badges).toHaveLength(2);
    for (const badge of badges) {
      expect(browserCascadedValue(badge, ["background", "background-color"])).toBe("#f0cf8a");
      expect(browserCascadedValue(badge, "color")).toBe("#1a120b");
    }
    // 14: short times; the full date and time stay in the title and the datetime.
    expect(
      Array.from(notifications.querySelectorAll("time"), (time) => [
        time.textContent,
        time.getAttribute("datetime"),
        time.getAttribute("title")?.replace(/\s/g, " ")
      ])
    ).toEqual([
      ["2h", "2026-12-15T15:00:00Z", "Dec 15, 2026, 10:00 AM EST"],
      ["Sat", "2026-12-12T15:00:00Z", "Dec 12, 2026, 10:00 AM EST"],
      ["Fri", "2026-12-11T15:00:00Z", "Dec 11, 2026, 10:00 AM EST"]
    ]);
    // 15, and every line the mockup leaves at the font's own height: the page's normal line height.
    expect(inheritedValue(notifications.querySelector("li")!, "line-height")).toBe("normal");
    expect(inheritedValue(match.querySelector(".psl-home-week-big")!, "line-height")).toBe("normal");
  });

  it("draws every tile as frames 1 and 2: the mockup's tints and its short muted descriptions", async () => {
    // An admin gets all four tiles (AID-901).
    mockHome({ currentSeason: NO_SEASON, roles: ["admin"] });

    renderHomeShell();

    await screen.findByRole("region", { name: "You're not in a season right now" });
    const tiles = Array.from(document.querySelectorAll(".psl-home-tile"));
    expect(tiles).toHaveLength(4);
    // 18: each tile's tint fades into the panel fill, as the mockup's .hm-tile.w, .r, .c and .p.
    expect(tiles.map((tile) => browserCascadedValue(tile, "--psl-home-tile-tint"))).toEqual([
      "rgba(239, 226, 192, 0.2)",
      "rgba(208, 112, 79, 0.3)",
      "rgba(185, 160, 90, 0.28)",
      "rgba(141, 104, 204, 0.32)"
    ]);
    for (const tile of tiles) {
      expect(browserCascadedValue(tile, ["background", "background-color"])).toBe(
        "linear-gradient(135deg, var(--psl-home-tile-tint), var(--psl-panel-bg) 70%)"
      );
      // 17, 19: Inter 13px in the muted color, the Commissioner and Admin tiles too.
      const copy = tile.querySelector(".psl-home-tile-copy")!;
      expect(browserCascadedValue(copy, ["font-family", "font"])).toBe("var(--psl-font-ui)");
      expect(browserCascadedValue(copy, ["font-size", "font"])).toBe("0.8125rem");
      expect(browserCascadedValue(copy, "line-height")).toBe("1.35");
      expect(browserCascadedValue(copy, "color")).toBe("var(--text-secondary)");
      expect(inheritedValue(tile.querySelector(".psl-home-tile-title")!, "line-height")).toBe("normal");
    }
  });

  // AID-715: the year only when the start is more than 11 months away.
  it.each([
    ["next month", "2027-01-31", "Starts Sun, Jan 31"],
    ["more than 11 months away", "2028-01-30", "Starts Sun, Jan 30, 2028"]
  ])("says an upcoming season starting %s as %s", async (_when, startDate, text) => {
    mockHome({
      currentSeason: { state: "upcoming", season_id: "season-2", season_name: "Season 5", start_date: startDate },
      pinToday: true
    });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "Season 5" });
    expect(season.querySelector(".psl-home-band-detail")?.textContent).toBe(text);
  });

  it("shows couldn't load as the shared error strip with its icon, and loading as two bare placeholder lines", async () => {
    let answerProfile: (response: Response) => void = () => undefined;
    const profileAnswer = new Promise<Response>((resolve) => {
      answerProfile = resolve;
    });
    mockHome({ profile: () => profileAnswer.then((response) => response.clone()) });

    renderHomeShell();

    // 25: no band around the lines while the season loads.
    const loading = (await screen.findByText("Loading your season…")).closest('[role="status"]')!;
    expect(loading.classList.contains("psl-home-band")).toBe(false);
    expect(loading.querySelectorAll(".psl-skeleton")).toHaveLength(2);
    expect(browserCascadedValue(loading, ["border", "border-width"])).toBeUndefined();

    // 24: the Schedule and Results pages' error strip, with its icon, and Try again at its end.
    await act(async () => {
      answerProfile(jsonResponse({ detail: "Internal profile trace" }, { status: 500 }));
    });
    const alert = (await screen.findByText("We couldn't load your season.")).closest('[role="alert"]')!;
    expect(alert.className).toBe("psl-match-inline is-error");
    expect(alert.closest(".psl-home-band")).toBeNull();
    expect(alert.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(alert.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
    const tryAgain = within(alert as HTMLElement).getByRole("button", { name: "Try again" });
    expect(tryAgain.className).toBe("button is-small");
    expect(browserCascadedValue(tryAgain, ["margin-left", "margin"])).toBe("auto");
  });

  it("folds Home into frame 4 on phones, Standing and Weekly Add compact and without their links (D-216)", async () => {
    mockHome({
      currentSeason: HOME_PLAYER_SEASON,
      notifications: [homeNotification(4, "Troi set your Week 3 match time", "2026-12-15T15:00:00Z")],
      pinToday: true
    });

    renderHomeShell();

    const season = await screen.findByRole("region", { name: "Season 4" });
    const week = await screen.findByRole("region", { name: "Your week" });
    const match = within(week).getByRole("article", { name: "Your match" });
    expect(await within(match).findByText("vs Troi")).toBeTruthy();
    await within(week).findByText("1 unread notification");
    const views = (element: Element) => [shownText(element, DESKTOP_VIEWPORT), shownText(element, PHONE_VIEWPORT)];

    // 26: the short tagline.
    expect(views(document.querySelector(".psl-home-hero-tagline")!)).toEqual([
      "Build your deck. Battle each season. Become a legend.",
      "Build your deck. Become a legend."
    ]);
    // 27, 28, 29: the week alone, no Active, and Continue season across the band at the band's 40px.
    expect(views(season.querySelector(".psl-home-band-detail")!)).toEqual([
      "Regular season · Week 3 of 9 · Sun, Dec 13 – Sat, Dec 19",
      "Week 3 of 9"
    ]);
    expect(views(season.querySelector(".psl-home-band")!)[1]).not.toContain("Active");
    const button = within(season).getByRole("link", { name: "Continue season" });
    expect(browserCascadedValue(button, "width", [], PHONE_VIEWPORT)).toBe("100%");
    expect(browserCascadedValue(button, "min-block-size", [], PHONE_VIEWPORT)).toBe("2.5rem");
    // 30: the match's status chip alone.
    expect(views(match.querySelector(".psl-home-week-sub")!)).toEqual(["Week 3 · Time not set", "Time not set"]);
    // 31: Standing, 3rd and the record, no League table.
    const standing = within(week).getByRole("article", { name: "Standing" });
    expect(views(standing.querySelector(".psl-home-week-big")!)).toEqual(["3rd of 9", "3rd"]);
    expect(views(standing.querySelector(".psl-home-week-sub")!)).toEqual(["3–1 · 75% win rate", "3–1"]);
    expect(views(standing)[1]).not.toContain("League table");
    // 32: Weekly Add, 2 packs over left, no link.
    const weeklyAdd = within(week).getByRole("article", { name: "Weekly Add" });
    await within(weeklyAdd).findByRole("button", { name: "Open Weekly Add" });
    expect(views(weeklyAdd.querySelector(".psl-home-week-big")!)).toEqual(["2 packs left", "2 packs"]);
    expect(views(weeklyAdd.querySelector(".psl-home-week-sub")!)).toEqual(["For this season", "left"]);
    expect(views(weeklyAdd)[1]).not.toContain("Open Weekly Add");
    // Frame 4's cards have no icons.
    for (const icon of week.querySelectorAll(".psl-home-week-key > svg")) {
      expect(browserCascadedValue(icon, "display", [], PHONE_VIEWPORT)).toBe("none");
    }
    // 33: the Vault tile's short name, the symbol still there.
    const vault = within(screen.getByRole("navigation", { name: "League destinations" })).getByRole("link", {
      name: /^Vault \/ Deck Builder\b/
    });
    expect(views(vault.querySelector(".psl-home-tile-title")!)).toEqual(["Vault / Deck Builder", "Vault"]);
    expect(vault.querySelector(".psl-home-tile-symbol")).not.toBeNull();
    // One row of tiles 14px apart on wider screens; two by two and 10px apart on phones, like Your week's cards.
    const tiles = document.querySelector(".psl-home-tiles")!;
    expect(browserCascadedValue(tiles, "grid-auto-flow")).toBe("column");
    expect(browserCascadedValue(tiles, "grid-auto-columns")).toBe("minmax(0, 1fr)");
    expect(browserCascadedValue(tiles, ["gap", "row-gap"])).toBe("0.875rem");
    expect(browserCascadedValue(tiles, "grid-auto-flow", [], PHONE_VIEWPORT)).toBe("row");
    expect(browserCascadedValue(tiles, "grid-template-columns", [], PHONE_VIEWPORT)).toBe("repeat(2, minmax(0, 1fr))");
    expect(browserCascadedValue(tiles, ["gap", "row-gap"], [], PHONE_VIEWPORT)).toBe("0.625rem");

    // Screen readers on a phone still hear every word: the short forms are hidden from them, the full ones only from sight.
    for (const short of document.querySelectorAll(".psl-text-short")) {
      expect(short.getAttribute("aria-hidden")).toBe("true");
    }
    expect(document.querySelectorAll(".psl-text-long[aria-hidden]")).toHaveLength(0);
  });

  // D-225: the mockups assume the page frame's and Home's width caps, which #790 had lifted.
  it("caps the page frame and Home's page again, as before #790", async () => {
    mockHome({ currentSeason: HOME_PLAYER_SEASON, pinToday: true });

    renderHomeShell();

    await screen.findByRole("region", { name: "Season 4" });
    const frame = document.querySelector(".psl-main > .container")!;
    // Bulma's .is-fluid lifts every cap with !important, so the frame is a plain container.
    expect(frame.className).toBe("container");
    // Full width under the 1rem cap, which shows below Bulma's 1344px (design-tokens pins 1440px and phones, D-227).
    expect(browserCascadedValue(frame, ["width", "inline-size"])).toBe("100%");
    expect(browserCascadedValue(frame, "max-width", [], { height: 900, width: 1100 })).toBe("min(1600px, calc(100vw - 2rem))");
    expect(browserCascadedValue(frame, ["padding", "padding-left"])).toBeUndefined();
    // Home is a start page for the week (#742): the season band, Your week and the tiles fit 1440×900 under 72rem.
    const page = document.querySelector(".psl-home-page")!;
    expect(browserCascadedValue(page, "max-width")).toBe("72rem");
    expect(browserCascadedValue(page, ["margin", "margin-left"])).toBe("0 auto");
  });
});


// A reload of a members-only page shows its navbar while the session check runs, with the controls' places held, so the
// header does not drop in and push the page down when the check answers (#770, AID-706).
describe("The navbar during the session check (#770)", () => {
  // What a place must share with the control it holds for, at the phone, compact-header and desktop widths. A shorthand
  // goes with its longhand, as the browser weighs them. A button's own reset (margin 0, border none) is left out: a span
  // has no margin either, and `.button`'s border width, which both have, wins over it.
  const BOX_PROPERTIES: Array<string | string[]> = [
    "display",
    "width",
    "height",
    "min-height",
    ["padding", "padding-top"],
    ["padding", "padding-right"],
    ["padding", "padding-bottom"],
    ["padding", "padding-left"],
    ["border", "border-width"],
    ["font", "font-family"],
    ["font", "font-size"],
    ["font", "font-weight"],
    "line-height",
    "letter-spacing",
    "white-space",
    "gap",
    "grid-area"
  ];
  // These inherit, so "inherit" is the same as no value.
  const INHERITED = new Set(["font-family", "font-size", "font-weight", "line-height", "letter-spacing", "white-space"]);
  const WIDTHS = [390, 1023, 1024, 1440];

  // The header's controls in page order: the menu button, the links' row and each link, and the avatar.
  function navbarControls(navbar: HTMLElement): Element[] {
    const links = navbar.querySelector(".navbar-start");
    const controls = [
      navbar.querySelector(".psl-navbar-burger"),
      links,
      ...Array.from(links?.children ?? []),
      navbar.querySelector(".psl-avatar-button")
    ];
    expect(controls).not.toContain(null);
    return controls as Element[];
  }

  function boxes(elements: Element[]): Array<Array<Array<string | undefined>>> {
    return elements.map((element) => {
      const valueOf = browserCascade(element);
      return WIDTHS.map((width) =>
        BOX_PROPERTIES.map((property) => {
          const value = valueOf(property, { height: 844, width });
          return value === "inherit" && INHERITED.has([property].flat().at(-1) ?? "") ? undefined : value;
        })
      );
    });
  }

  function holdEveryRequest() {
    globalThis.fetch = vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch;
  }

  // The session check answers when the test says; every other request is the profile route's.
  function holdSessionCheck(): (response: Response) => void {
    let answer: (response: Response) => void = () => undefined;
    const sessionAnswer = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const baseFetch = createProfileRouteFetch();
    globalThis.fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === "/api/v1/auth/me" ? sessionAnswer : baseFetch(input, init)
    ) as unknown as typeof fetch;
    return answer;
  }

  it.each([
    ["/home", "Progressive Sealed League"],
    ["/profile", "Profile"],
    ["/vault", "Vault / Deck Builder"],
    ["/seasons/season-1", "Season"],
    ["/seasons/season-1/season-vault-deck-builder", "Season Pool / Decks"],
    ["/season-invites", "Season Invite"],
    ["/commissioner", "Commissioner portal"],
    ["/admin", "Admin portal"]
  ])("shows %s's logo, title and unseen places for its controls while the session check is pending", (path, title) => {
    localStorage.setItem(SEASON_LINK_STORAGE_KEY, "true");
    holdEveryRequest();

    renderProfileShell(path);

    const navbar = screen.getByRole("navigation", { name: "main navigation" });
    expect(screen.getByRole("status").textContent).toContain("Checking your PSL session");
    // The route's title is the page's one h1 (#684), in the app's theme from the start.
    expect(within(navbar).getByRole("heading", { level: 1, name: title })).toBeTruthy();
    expect(headingProblems()).toEqual([]);
    expect(document.documentElement.getAttribute("data-psl-theme")).toBe("dark");
    // Only the logo can be reached or heard: no menu button, page link or user menu, and no one's name or picture.
    expect(within(navbar).getAllByRole("link").map((link) => link.getAttribute("aria-label"))).toEqual(["Home"]);
    expect(navbar.querySelectorAll("a, button, input, select, textarea, [tabindex]")).toHaveLength(1);
    expect(within(navbar).queryAllByRole("button")).toEqual([]);
    expect(within(navbar).queryByRole("navigation", { name: "Primary destinations" })).toBeNull();
    expect(navbar.querySelectorAll("img")).toHaveLength(1);
    expect(navbar.textContent).not.toMatch(/planeswalker/i);
    // Each control's place, as the Season link's slot (#687): its classes, so its box, and nothing anyone can see or hear.
    const places = navbarControls(navbar);
    expect(places.map((place) => [place.tagName, place.className, place.textContent])).toEqual([
      ["SPAN", "button psl-navbar-burger psl-navbar-item-placeholder", ""],
      ["DIV", "navbar-start", "HomeProfileSeasonVault / Deck Builder"],
      ["SPAN", "navbar-item psl-navbar-item-placeholder", "Home"],
      ["SPAN", "navbar-item psl-navbar-item-placeholder", "Profile"],
      ["SPAN", "navbar-item psl-navbar-item-placeholder", "Season"],
      ["SPAN", "navbar-item psl-navbar-item-placeholder", "Vault / Deck Builder"],
      ["SPAN", "button psl-avatar-button psl-navbar-item-placeholder", ""]
    ]);
    for (const place of places) {
      expect(place.closest('[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it("holds the Season link's place during the check only when this browser's last profile had a season (#687)", () => {
    holdEveryRequest();

    renderProfileShell("/profile");

    const navbar = screen.getByRole("navigation", { name: "main navigation" });
    expect(navbar.querySelector(".navbar-start")?.textContent).toBe("HomeProfileVault / Deck Builder");
  });

  it("turns the places into the real menu button, links and user menu in the same navbar and the same boxes once the check says signed in", async () => {
    localStorage.setItem(SEASON_LINK_STORAGE_KEY, "true");
    const answerSession = holdSessionCheck();

    renderProfileShell("/profile");

    const navbar = screen.getByRole("navigation", { name: "main navigation" });
    const placeBoxes = boxes(navbarControls(navbar));

    answerSession(verifiedUserResponse());

    expect(await screen.findByRole("link", { name: "Season: League Season Alpha" })).toBeTruthy();
    expect(await screen.findByRole("heading", { name: "planeswalker" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "main navigation" })).toBe(navbar);
    expect(within(navbar).getByRole("button", { name: "Menu" })).toBeTruthy();
    expect(within(navbar).getByRole("button", { name: "Open user menu" })).toBeTruthy();
    const primaryNavigation = within(navbar).getByRole("navigation", { name: "Primary destinations" });
    expect(within(primaryNavigation).getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Home",
      "Profile",
      "Season",
      "Vault / Deck Builder"
    ]);
    expect(navbar.querySelector(".psl-navbar-item-placeholder")).toBeNull();
    // Each control takes its place's box at every width, so nothing moves.
    expect(boxes(navbarControls(navbar))).toEqual(placeBoxes);
  });

  it("leaves a signed-out visitor on Log in with no navbar", async () => {
    const answerSession = holdSessionCheck();

    renderProfileShell("/profile");

    expect(screen.getByRole("navigation", { name: "main navigation" })).toBeTruthy();

    answerSession(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }));

    expect(await screen.findByRole("heading", { level: 1, name: "Log in" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
  });

  // The season page opens its workspace with the season's name in the history entry, and a reload keeps that entry.
  const SAVED_WORKSPACE_ENTRY = {
    pathname: "/seasons/season-1/season-vault-deck-builder",
    search: "?open=pool",
    state: { seasonName: "Saved Spring League" }
  };

  function pageTitles(): string[] {
    return screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent ?? "");
  }

  it("titles a reloaded season workspace by its route, not the season name saved in its history entry, while the check is pending", () => {
    holdEveryRequest();

    renderProfileShell(SAVED_WORKSPACE_ENTRY);

    expect(screen.getByRole("navigation", { name: "main navigation" })).toBeTruthy();
    expect(pageTitles()).toEqual(["Season Pool / Decks"]);
    expect(document.body.textContent).not.toContain("Saved Spring League");
  });

  it("never shows a signed-out visitor the season name saved in a reloaded workspace's history entry", async () => {
    const answerSession = holdSessionCheck();

    renderProfileShell(SAVED_WORKSPACE_ENTRY);

    expect(pageTitles()).toEqual(["Season Pool / Decks"]);
    expect(document.body.textContent).not.toContain("Saved Spring League");

    answerSession(jsonResponse({ error: { code: "unauthenticated" } }, { status: 401 }));

    expect(await screen.findByRole("heading", { level: 1, name: "Log in" })).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
    expect(document.body.textContent).not.toContain("Saved Spring League");
  });

  it("titles a reloaded season workspace with its saved season name once the check says signed in, as before", async () => {
    const answerSession = holdSessionCheck();

    renderProfileShell(SAVED_WORKSPACE_ENTRY);
    answerSession(verifiedUserResponse());

    const navbar = screen.getByRole("navigation", { name: "main navigation" });
    expect(await within(navbar).findByRole("heading", { level: 1, name: "Saved Spring League" })).toBeTruthy();
  });

  it.each([
    "/",
    "/login",
    "/signup",
    "/reset-password",
    "/verify-email",
    "/verification-required",
    "/window/seasons/season-1/rules",
    "/window/import"
  ])("shows no navbar on %s while the session check is pending", async (path) => {
    holdEveryRequest();

    renderProfileShell(path);
    await act(async () => undefined);

    expect(screen.queryByRole("navigation", { name: "main navigation" })).toBeNull();
  });
});
