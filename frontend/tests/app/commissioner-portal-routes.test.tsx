import { readFileSync } from "node:fs";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep, fireConfirmStep, findLeaveDialog, findStepDialog } from "../confirmStep";
import { browserCascadedValue, cascadedValue, PHONE_VIEWPORT } from "../cssCascade";
import { MemoryDataRouter } from "../dataRouter";
import { holdAnswers } from "../heldAnswers";
import { knownFailure } from "../knownFailure";
import { headingProblems } from "../headings";
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { SANDBOX_OFFSET_STORAGE_KEY } from "../../src/app/sandboxClock";
import { PAGE_ID } from "../../src/app/viewerWindows";
import { SEASON_SETTING_DEFAULTS } from "../../src/features/seasons/seasonSettings";
import { AppRoutes } from "../../src/routes/AppRoutes";

const originalFetch = globalThis.fetch;
const appStyles = readFileSync("src/styles/app.css", "utf-8");
const normalizedAppStyles = appStyles.replace(/\r\n/g, "\n");

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function verifiedUserResponse(permissions: string[] = [], roles: string[] = ["member"]): Response {
  return jsonResponse({
    user: {
      id: "user-1",
      email: "commissioner@example.test",
      username: "commish",
      display_name: "Commissioner",
      email_verified: true,
      disabled: false,
      roles,
      permissions
    }
  });
}

function seasonDetail(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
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
    // Cancel season would go through: no results and no Weekly Adds yet (#910).
    can_cancel: true,
    auto_archive_due_at: null,
    ...overrides
  };
}

function seasonEnvelope(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({ season: seasonDetail(overrides) });
}

const SETTINGS_STALE = "These settings changed since you opened them. Check them and save again.";
const RULES_STALE = "These rules changed since you opened them. Check them and save again.";
// A refused rules save whose reload matches the text typed here: nothing is left to save (#969).
const RULES_MATCH = "These rules were saved elsewhere, and yours match the saved copy.";

// A season as the server keeps it (#909): a settings save from a version other than the stored one, as an old page sends,
// is refused, and each save answers the next version.
function settingsServer(season: Record<string, unknown>) {
  let version = 1;
  let rulesVersion = 1;
  const server = {
    season: {
      ...seasonDetail(season),
      settings_version: "2026-05-25T12:00:00.000001Z",
      rules_version: "rules-1"
    } as Record<string, unknown>,
    // Another device's save, or an admin's.
    changeElsewhere(changes: Record<string, unknown>) {
      version += 1;
      server.season = { ...server.season, ...changes, settings_version: `2026-05-25T12:00:00.00000${version}Z` };
      if ("rules_text" in changes) {
        rulesVersion += 1;
        server.season.rules_version = `rules-${rulesVersion}`;
      }
    },
    save(body: unknown): Response {
      const { settings_version: sentVersion, ...settings } = body as Record<string, unknown>;
      if (sentVersion !== server.season.settings_version) {
        return jsonResponse({ error: { code: "season_settings_stale", message: SETTINGS_STALE } }, { status: 409 });
      }
      server.changeElsewhere(settings);
      return jsonResponse({ season: server.season });
    },
    // The rules have their own table, so a rules save leaves the settings version alone; an old rules version is
    // refused (#969).
    saveRules(body: unknown): Response {
      const { rules_text: rulesText, rules_version: sentVersion } = body as { rules_text: string; rules_version: string };
      if (sentVersion !== server.season.rules_version) {
        return jsonResponse({ error: { code: "season_rules_stale", message: RULES_STALE } }, { status: 409 });
      }
      rulesVersion += 1;
      server.season = { ...server.season, rules_text: rulesText, rules_version: `rules-${rulesVersion}` };
      return jsonResponse({
        rules_text: rulesText,
        rules_updated_at: "2026-12-01T17:00:00Z",
        rules_updated_by_name: "Commissioner",
        rules_version: server.season.rules_version
      });
    },
    publish(): Response {
      server.changeElsewhere({ lifecycle_phase: "scheduled", status: "scheduled" });
      return jsonResponse({ season: server.season });
    }
  };
  return server;
}

function draftListResponse(items: Record<string, unknown>[] = []): Response {
  return jsonResponse({
    items,
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function upcomingListResponse(items: Record<string, unknown>[] = [
  seasonDetail({
    active_participant_count: 1,
    lifecycle_phase: "scheduled",
    name: "Upcoming Season",
    status: "scheduled"
  })
]): Response {
  return jsonResponse({
    items,
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function commissionerDashboardResponse(
  overrides: Record<string, unknown> = {}
): Response {
  return jsonResponse({
    focus: "none",
    season: null,
    current_week_label: null,
    members: [],
    ...overrides
  });
}

function standingsResponse(emberMagePoints = 5): Response {
  return jsonResponse({
    standings: [
      {
        rank: 1,
        member: { id: "user-1", username: "commish", display_name: "Commissioner" },
        match_record: "2-0",
        game_wins: 4,
        total_points: 10,
        power_ranking: "-"
      },
      {
        rank: 2,
        member: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
        match_record: "1-1",
        game_wins: 3,
        total_points: emberMagePoints,
        power_ranking: "-"
      }
    ]
  });
}

function scheduleEnvelope(
  overrides: Record<string, unknown> = {},
  matchStartDate = "2026-07-11",
  round3StartDate = "2026-07-18"
): Response {
  return jsonResponse({
    schedule: {
      id: "schedule-1",
      season_id: "season-1",
      status: "published",
      version: 1,
      published_at: "2026-06-01T12:00:00Z",
      rounds: [
        { id: "round-1", round_number: 1, label: "Week 1", round_start_date: "2026-06-06" },
        { id: "round-2", round_number: 2, label: "Week 2", round_start_date: matchStartDate },
        { id: "round-3", round_number: 3, label: "Week 3", round_start_date: round3StartDate }
      ],
      matches: [
        {
          id: "match-1",
          round_number: 2,
          round_label: "Week 2",
          round_start_date: matchStartDate,
          status: "scheduled",
          is_bye: false,
          is_main_table: false,
          player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
          player_two: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
          bye_player: null,
          agreed_match_time_at: null,
          agreed_match_date: null,
          agreed_match_time_set_by_user_id: null
        }
      ],
      validation: {
        is_valid: true,
        blockers: [],
        expected_rounds: 3,
        expected_pairings: 3
      },
      warnings: [],
      ...overrides
    }
  });
}

function participantsResponse(canInviteUsers = true): Response {
  return jsonResponse({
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
        user: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
        role: "member",
        status: "active",
        joined_via: "invite_acceptance",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null,
        available_actions: []
      }
    ],
    pending_invites: [],
    capabilities: {
      can_invite_users: canInviteUsers,
      can_remove_participants: true
    },
    pagination: { limit: 50, offset: 0, has_more: false }
  });
}

function playoffBracketEnvelope(
  status: "draft" | "finalized" | "published" = "draft",
  id = "bracket-1"
): Response {
  const draft = status === "draft";
  return jsonResponse({
    playoff_bracket: {
      id,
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
          final_place: null,
          final_label: null
        },
        {
          id: "seed-2",
          seed_number: 2,
          user_id: "user-2",
          season_participant_id: "participant-2",
          final_place: null,
          final_label: null
        }
      ],
      matches: [
        {
          id: "playoff-match-1",
          round_number: 1,
          match_number: 1,
          label: "Semifinal",
          bracket_stage: "semifinal",
          match_id: "match-5",
          player_one_seed_number: 1,
          player_one_user_id: "user-1",
          player_two_seed_number: 2,
          player_two_user_id: "user-2",
          winner_user_id: null,
          loser_user_id: null,
          winner_place: 1,
          loser_place: 2
        }
      ],
      warnings: []
    }
  });
}

function upcomingDraftScheduleResponse(overrides: Record<string, unknown> = {}): Response {
  return scheduleEnvelope({
    status: "draft",
    published_at: null,
    rounds: [
      { id: "round-1", round_number: 1, label: "Week 1", round_start_date: "2026-06-06" },
      { id: "round-2", round_number: 2, label: "Week 2", round_start_date: "2026-06-13" },
      { id: "round-3", round_number: 3, label: "Week 3", round_start_date: "2026-06-20" }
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
        player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
        player_two: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
        bye_player: null,
        agreed_match_time_at: null,
        agreed_match_date: null,
        agreed_match_time_set_by_user_id: null
      },
      {
        id: "match-2",
        round_number: 2,
        round_label: "Week 2",
        round_start_date: "2026-06-13",
        status: "scheduled",
        is_bye: false,
        is_main_table: false,
        player_one: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
        player_two: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
        bye_player: null,
        agreed_match_time_at: null,
        agreed_match_date: null,
        agreed_match_time_set_by_user_id: null
      },
      {
        id: "match-3",
        round_number: 3,
        round_label: "Week 3",
        round_start_date: "2026-06-20",
        status: "scheduled",
        is_bye: false,
        is_main_table: false,
        player_one: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
        player_two: { id: "user-1", username: "commish", display_name: "Commissioner" },
        bye_player: null,
        agreed_match_time_at: null,
        agreed_match_date: null,
        agreed_match_time_set_by_user_id: null
      }
    ],
    validation: {
      is_valid: true,
      blockers: [],
      expected_rounds: 3,
      expected_pairings: 3
    },
    ...overrides
  });
}

function createSeasonDefaultsResponse(overrides: Record<string, unknown> = {}): Response {
  return jsonResponse({
    season_start_date: "2026-09-26",
    week_start_day: "saturday",
    ...overrides
  });
}

function inviteSearchResponse(): Response {
  return jsonResponse({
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
        username: "sentmage",
        invite_id: "invite-sent",
        invite_status: "pending",
        can_invite: false
      },
      {
        user_id: "user-4",
        username: "acceptedmage",
        invite_id: "invite-accepted",
        invite_status: "accepted",
        can_invite: false
      },
      {
        user_id: "user-5",
        username: "declinedmage",
        invite_id: "invite-declined",
        invite_status: "declined",
        can_invite: true
      },
      {
        user_id: "user-6",
        username: "failmage",
        invite_id: null,
        invite_status: "inviteable",
        can_invite: true
      }
    ],
    pagination: { limit: 25, offset: 0, has_more: false }
  });
}

function inviteCandidateResponse(username: string): Response {
  return jsonResponse({
    items: [
      { user_id: `user-${username}`, username, invite_id: null, invite_status: "inviteable", can_invite: true }
    ],
    pagination: { limit: 100, offset: 0, has_more: false }
  });
}

function julyAndAugustUpcomingResponse(): Response {
  return upcomingListResponse([
    seasonDetail({
      id: "season-1",
      lifecycle_phase: "scheduled",
      name: "July League",
      season_start_date: "2026-07-04",
      status: "scheduled"
    }),
    seasonDetail({
      id: "season-2",
      lifecycle_phase: "scheduled",
      name: "August League",
      season_start_date: "2026-08-01",
      status: "scheduled"
    })
  ]);
}

// A fetch answer the test hands out when it chooses.
function deferredResponse() {
  let answer: (response: Response) => void = () => undefined;
  const promise = new Promise<Response>((resolve) => {
    answer = resolve;
  });
  return { answer, promise };
}

async function answerLate(answer: (response: Response) => void, response: Response) {
  await act(async () => {
    answer(response);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// A schedule still loading shows no table, no empty message and no error, and cannot be shuffled.
function expectScheduleLoading(schedule: HTMLElement) {
  expect(within(schedule).queryByRole("table")).toBeNull();
  expect(within(schedule).queryByText("No schedule yet.")).toBeNull();
  expect(screen.queryByText("The schedule couldn't be loaded.")).toBeNull();
  expect(within(schedule).getByText("Loading schedule…")).toBeTruthy();
}

// An opened upcoming season also loads its roster and its schedule. A test that isn't about them keeps them out of its
// answers and call counts; `hasSchedule` leaves the schedule in them.
function openSeasonFetch(answer: (input: string, init?: RequestInit) => unknown, hasSchedule = false): typeof fetch {
  return ((input: string, init?: RequestInit) => {
    if (input.includes("/participants?")) {
      return Promise.resolve(participantsResponse());
    }
    if (!hasSchedule && input.includes("/schedule?view=")) {
      return Promise.resolve(
        jsonResponse({ error: { code: "schedule_not_found", message: "Schedule was not found." } }, { status: 404 })
      );
    }
    return answer(input, init);
  }) as unknown as typeof fetch;
}

// Like the backend set search, a query matches set name or code, ignoring case.
function setSearchResponse(query = ""): Response {
  const needle = query.toLowerCase();
  const items = [
    {
      id: "set-fdn",
      code: "fdn",
      name: "Foundations",
      set_type: "expansion",
      released_at: "2024-11-15",
      card_count: 730,
      icon_svg_uri: null
    },
    {
      id: "set-fdc",
      code: "fdc",
      name: "Foundations Commander",
      set_type: "commander",
      released_at: "2024-11-15",
      card_count: 185,
      icon_svg_uri: null
    },
    {
      id: "set-dft",
      code: "dft",
      name: "Aetherdrift",
      set_type: "expansion",
      released_at: "2025-02-14",
      card_count: 397,
      icon_svg_uri: null
    }
  ].filter((set) => set.name.toLowerCase().includes(needle) || set.code.includes(needle));
  return jsonResponse({
    items,
    pagination: { limit: 50, offset: 0, has_more: false, total_count: items.length }
  });
}

// Create a Season keeps its save buttons off until the defaults of a new draft are in (#869).
async function findEnabledButton(name: string): Promise<HTMLElement> {
  const button = (await screen.findByRole("button", { name })) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  return button;
}

// Answers the Create a Season page loads, then every set search; any other call is a draft save.
function createSeasonWithSetSearchFetchMock(drafts: Record<string, unknown>[] = []) {
  return vi
    .fn()
    .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
    .mockResolvedValueOnce(createSeasonDefaultsResponse())
    .mockResolvedValueOnce(draftListResponse(drafts))
    .mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/api/v1/cards/sets/search")
          ? setSearchResponse(new URL(path, "http://localhost").searchParams.get("q") ?? "")
          : seasonEnvelope({ selected_set: null, selected_set_id: null })
      )
    );
}

// Create a Season and Upcoming Seasons ask for the dashboard too, only to name its season in the sidebar (#724). This
// answers those with no season in focus, so a test's own answers stay in order; the #724 tests below cover the request.
// Every other page counts the saved drafts and the upcoming seasons for the sidebar (#722): those are empty here too.
function renderAt(path: string, onPathChange?: (path: string) => void) {
  const testFetch = globalThis.fetch;
  let currentPath = path;
  globalThis.fetch = ((input, init) => {
    const url = String(input);
    const isCreatePage = currentPath === "/commissioner/create-season";
    const isUpcomingPage = currentPath === "/commissioner/upcoming-seasons";
    if (url === "/api/v1/seasons/commissioner/dashboard" && (isCreatePage || isUpcomingPage)) {
      return Promise.resolve(commissionerDashboardResponse());
    }
    if (
      (url.startsWith("/api/v1/seasons/drafts?") && !isCreatePage) ||
      (url.startsWith("/api/v1/seasons/commissioner/upcoming?") && !isUpcomingPage)
    ) {
      return Promise.resolve(draftListResponse([]));
    }
    return testFetch(input, init);
  }) as typeof fetch;
  const recordPath = (nextPath: string) => {
    currentPath = nextPath;
    onPathChange?.(nextPath);
  };
  return render(
    <MemoryDataRouter initialEntries={[path]}>
      <PathRecorder onPathChange={recordPath} />
      <AppRoutes />
    </MemoryDataRouter>
  );
}

function PathRecorder({ onPathChange }: { onPathChange: (path: string) => void }) {
  const { pathname, search } = useLocation();
  useEffect(() => onPathChange(`${pathname}${search}`), [onPathChange, pathname, search]);
  return null;
}

// The week a week picker shows, "Week 2 of 3", whatever dates follow it (#722).
function weekShown(week: string | RegExp) {
  return (_content: string, element: Element | null) => {
    const text = element?.classList.contains("psl-season-week-picker-field") ? (element.textContent ?? "") : "";
    return typeof week === "string" ? text.startsWith(`${week} ·`) : week.test(text);
  };
}

// An element's words without the ones only drawn, such as a rail item's short name for phones (#722).
function readText(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll("[aria-hidden='true']").forEach((node) => node.remove());
  return (copy.textContent ?? "").trim();
}

// Each Before you can publish row as a screen reader reads it: its status, then its words (#688).
function publishChecklistRows(checklist: HTMLElement): string[] {
  return within(checklist)
    .getAllByRole("listitem")
    .map((row) => {
      const copy = row.cloneNode(true) as HTMLElement;
      copy.querySelectorAll("[aria-hidden='true'], button").forEach((node) => node.remove());
      return copy.textContent ?? "";
    });
}

// The help and error texts a field is described by, in order.
function describedByText(field: HTMLElement): string {
  return (field.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

// Whether closing the tab would ask. Leaving in the app stops asking in the same effects, just after a save shows, so a
// test waits for this before it clicks a link (#727).
function leaveWarns(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

// The body of the app.css rule with exactly this selector, or "".
function cssRuleBody(selector: string): string {
  const start = normalizedAppStyles.indexOf(`\n${selector} {\n`);
  if (start < 0) {
    return "";
  }
  const bodyStart = start + selector.length + 4;
  return normalizedAppStyles.slice(bodyStart, normalizedAppStyles.indexOf("\n}", bodyStart));
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// The days before the fixtures' season starts (2026-06-06), when its dates can still change.
function beforeTheSeason() {
  vi.useFakeTimers({ now: new Date("2026-06-01T16:00:00Z"), toFake: ["Date"] });
}

describe("Commissioner portal routes", () => {
  it("blocks users without Commissioner or Admin permissions before loading portal content", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks users with only narrow Admin portal permissions before loading portal content", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(verifiedUserResponse(["audit.read"]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows Admin users to access the Commissioner dashboard without effective permissions", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse([], ["admin"]))
      .mockResolvedValueOnce(commissionerDashboardResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByRole("heading", { name: "Commissioner portal" })).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("announces Commissioner loading while keeping unavailable history honest", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockImplementationOnce(() => new Promise(() => undefined));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect((await screen.findByText("Loading Commissioner dashboard…")).closest('[role="status"]')).not.toBeNull();
    // The reason shows on the item and is part of its name, not only in a tooltip or to screen readers (#701, #724).
    const completedSeasonsAction = screen.getByRole("button", {
      name: "Completed Seasons Not built yet"
    }) as HTMLButtonElement;
    expect(completedSeasonsAction.disabled).toBe(true);
    const reason = within(completedSeasonsAction).getByText("Not built yet");
    expect(reason.className).not.toContain("is-sr-only");
    // At the item's right end, on one line.
    expect(cascadedValue(reason, "margin-left")).toBe("auto");
    expect(cascadedValue(reason, "white-space")).toBe("nowrap");
    expect(screen.queryByText("No completed seasons yet")).toBeNull();
  });

  it.each([
    { viewer: "Season settings write", permissions: ["season_overview.read", "season_settings.write"], roles: ["member"], showsLink: true },
    { viewer: "the Admin role with no grants", permissions: [], roles: ["admin"], showsLink: true },
    // Gets through the portal's guard, but can't create a season.
    { viewer: "only Season overview write", permissions: ["season_overview.write"], roles: ["member"], showsLink: false }
  ])("points an empty Upcoming Seasons list to Create a Season only for a viewer who can create one: $viewer (#701)", async ({ permissions, roles, showsLink }) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(permissions, roles))
      .mockResolvedValueOnce(upcomingListResponse([]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/upcoming-seasons");

    expect(await screen.findByText("No upcoming seasons.")).toBeTruthy();
    const createLink = screen.queryByRole("link", { name: "Create a season" });
    if (showsLink) {
      expect(createLink?.getAttribute("href")).toBe("/commissioner/create-season");
    } else {
      expect(createLink).toBeNull();
    }
  });

  it("shows no empty Upcoming Seasons state while the list loads (#701)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockImplementationOnce(() => new Promise(() => undefined));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/upcoming-seasons");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    // It says it is loading (#725).
    expect(screen.getByRole("status").textContent).toBe("Loading upcoming seasons…");
    expect(screen.queryByText("No upcoming seasons.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Create a season" })).toBeNull();
  });

  it("keeps a failed Upcoming Seasons load on the page with Try again, never as no upcoming seasons (#701, #725)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(upcomingListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/upcoming-seasons");

    const loadError = await screen.findByRole("alert");
    expect(loadError.textContent).toContain("The upcoming seasons couldn't be loaded.");
    // A strip on the page, not a toast that closes by itself.
    expect(screen.queryByRole("button", { name: "Dismiss notification" })).toBeNull();
    expect(screen.queryByText("Loading upcoming seasons…")).toBeNull();
    expect(screen.queryByText("No upcoming seasons.")).toBeNull();
    expect(screen.queryByRole("link", { name: "Create a season" })).toBeNull();

    await user.click(within(loadError).getByRole("button", { name: "Try again" }));

    expect((await screen.findAllByText("Upcoming Season")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("The upcoming seasons couldn't be loaded.")).toBeNull();
    expect(screen.queryByText("No upcoming seasons.")).toBeNull();
  });

  it("renders Dashboard as the Commissioner landing action above Create a Season", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(commissionerDashboardResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const mainNavigation = await screen.findByRole("navigation", { name: "main navigation" });
    expect(within(mainNavigation).getByRole("heading", { name: "Commissioner portal" })).toBeTruthy();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    const portalSections = screen.getByLabelText("Commissioner portal sections");
    const sidebarActions = within(portalSections).getAllByRole("button");

    expect(sidebarActions.map(readText)).toEqual([
      "Dashboard",
      "Create a Season",
      "Upcoming Seasons",
      "Completed Seasons Not built yet"
    ]);
    const dashboardAction = within(portalSections).getByRole("button", { name: "Dashboard" });
    expect(dashboardAction.getAttribute("aria-pressed")).toBe("true");
    expect(dashboardAction.getAttribute("aria-current")).toBe("page");
    // The navbar names the portal and the dashboard labels itself, so the sidebar repeats neither (#699).
    expect(within(portalSections).queryByText("Commissioner")).toBeNull();
    expect(within(portalSections).getAllByText("Dashboard")).toHaveLength(1);
    for (const actionName of ["Create a Season", "Upcoming Seasons", "Completed Seasons Not built yet"]) {
      expect(within(portalSections).getByRole("button", { name: actionName }).getAttribute("aria-pressed")).toBe(
        "false"
      );
    }
    const completedSeasonsAction = within(portalSections).getByRole("button", {
      name: "Completed Seasons Not built yet"
    }) as HTMLButtonElement;
    expect(completedSeasonsAction.disabled).toBe(true);
    // The visible reason on it replaces the tooltip (#701).
    expect(completedSeasonsAction.hasAttribute("title")).toBe(false);
    expect(screen.getByRole("heading", { name: "Dashboard" })).toBeTruthy();
    expect(screen.getByText("No active season")).toBeTruthy();
    expect(screen.queryByText("Season setup pending")).toBeNull();
    expect(screen.queryByRole("tablist", { name: "Commissioner sections" })).toBeNull();
    expect(screen.queryByText("Loading Commissioner portal...")).toBeNull();
    expect(screen.queryByText("Friday Sealed")).toBeNull();
  });

  it("renders the current season Dashboard control panel and highlights standings rows for card-pool follow-up", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 3",
          members: [
            {
              user: { id: "user-1", username: "commish", display_name: "Commissioner" },
              position: 1,
              match_record: "2-0",
              total_card_pool_count: 52
            },
            {
              user: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              position: 2,
              match_record: "1-1",
              total_card_pool_count: 0
            }
          ]
        })
      )
      .mockResolvedValueOnce(scheduleEnvelope())
      .mockResolvedValueOnce(standingsResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByRole("heading", { name: "Current Season" })).toBeTruthy();
    expect(screen.getAllByText("Current Season").length).toBeGreaterThanOrEqual(1);
    // One band: the phase, the week, the season's status and its dates (#722).
    const band = screen.getByRole("region", { name: "Current Season" });
    expect(await within(band).findByText(/^Regular season · Week 3/)).toBeTruthy();
    expect(within(band).getByText("Active")).toBeTruthy();
    expect([...band.querySelectorAll("dt, dd")].map((cell) => cell.textContent)).toEqual([
      "Season",
      expect.stringMatching(/ – Sat, Aug 29/),
      "Playoffs",
      expect.stringMatching(/^Sat, Sep 5/)
    ]);
    expect(screen.queryByText(/\d{4}-\d{2}-\d{2}/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Message center" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open season" })).toBeTruthy();
    const standings = await screen.findByLabelText("Current season standings");
    expect(within(standings).getByRole("heading", { name: "Standings" })).toBeTruthy();
    expect((await within(standings).findAllByRole("columnheader")).map((cell) => cell.textContent)).toEqual([
      "#",
      "Player",
      "Record",
      "Points",
      "Games",
      "Card pool"
    ]);
    expect(within(standings).getByText("10")).toBeTruthy();
    expect(within(standings).getByText("52 ✓")).toBeTruthy();
    expect(within(standings).getByText("Needs card pool")).toBeTruthy();
    expect(screen.queryByLabelText("Current season members")).toBeNull();
    const emberStanding = within(standings).getByRole("row", { name: /^2 Ember Mage/i });
    expect(emberStanding.className).toBe("is-flagged");
    expect(emberStanding.title).toBe("Card pool compliance needs follow-up");
  });

  it("renders a closeout and playoff-prep panel for the current season dashboard", async () => {
    // Saturday Aug 1: Week 3 (Jul 18 to Jul 24) has closed. Only Date is faked, so Testing Library's polling keeps running.
    vi.useFakeTimers({ now: new Date("2026-08-01T16:00:00Z"), toFake: ["Date"] });
    const bracket = deferredResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "playoffs.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            // The old playoff_slots setting no longer limits who is seeded.
            playoff_slots: 1,
            status: "active"
          }),
          current_week_label: "Week 8",
          members: [
            {
              user: { id: "user-1", username: "commish", display_name: "Commissioner" },
              position: 1,
              match_record: "2-0",
              total_card_pool_count: 52
            },
            {
              user: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              position: 2,
              match_record: "1-1",
              total_card_pool_count: 0
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        scheduleEnvelope({
          matches: [
            {
              id: "match-1",
              round_number: 3,
              round_label: "Week 3",
              round_start_date: "2026-07-18",
              status: "scheduled",
              is_bye: false,
              is_main_table: false,
              player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
              player_two: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              bye_player: null,
              agreed_match_time_at: null,
              agreed_match_date: null,
              agreed_match_time_set_by_user_id: null
            }
          ]
        })
      )
      .mockResolvedValueOnce(standingsResponse(1))
      .mockReturnValueOnce(bracket.promise);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    expect(within(panel).getByRole("heading", { name: "Closeout & playoff prep" })).toBeTruthy();
    // The seeds are a compact table, stacked under the checklist rather than beside it (#679).
    const seeds = await within(panel).findByRole("table", { name: "Seed preview" });
    expect(within(seeds).getAllByRole("rowheader").map((cell) => cell.textContent)).toEqual([
      "Commissioner",
      "Ember Mage"
    ]);
    // Singular and plural agree (#686).
    expect(within(seeds).getByText("10 points")).toBeTruthy();
    expect(within(seeds).getByText("1 point")).toBeTruthy();
    // Plain words, not "route" or "backend" (#686).
    expect(within(panel).queryByText(/route|backend/i)).toBeNull();
    // Week 3's window has closed, so its unconfirmed match is overdue.
    expect(within(panel).getByText("1 match needs a result")).toBeTruthy();
    expect(within(panel).getByText("Week 3: Commissioner vs Ember Mage has no result.")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: "Open match Commissioner vs Ember Mage" })).toBeTruthy();
    const generate = within(panel).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement;
    expect(generate.disabled).toBe(true);
    bracket.answer(jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 }));
    // Why it is off is text beside it (#722), once the bracket's answer replaces "Checking bracket…" (AID-906).
    await waitFor(() =>
      expect([generate.disabled, describedByText(generate)]).toEqual([true, "Generate needs a result for the 1 match above."])
    );

    const schedule = await screen.findByLabelText("Current season schedule");
    fireEvent.click(await within(schedule).findByRole("button", { name: "Next week" }));
    fireEvent.click(await within(schedule).findByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText("Needs closeout")).toBeTruthy();
    expect(within(schedule).getByRole("button", { name: "Open match Commissioner vs Ember Mage" })).toBeTruthy();
  });

  // Weeks run Saturday to Friday on the New York calendar; Week 3 is the last regular-season week (#679).
  function playoffPrepFetchMock(
    weekTwoStatus: string,
    scheduleResponse: Response | Promise<Response> = playoffPrepSchedule(weekTwoStatus)
  ) {
    return vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "playoffs.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({ lifecycle_phase: "regular_season", name: "Current Season", status: "active" }),
          current_week_label: "Week 2",
          members: []
        })
      )
      .mockResolvedValueOnce(scheduleResponse)
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
  }

  function playoffPrepSchedule(weekTwoStatus: string): Response {
    const match = (id: string, round: number, start: string, status: string, players: string[]) => ({
      id,
      round_number: round,
      round_label: `Week ${round}`,
      round_start_date: start,
      status,
      is_bye: false,
      is_main_table: false,
      player_one: { id: players[0], username: players[0], display_name: players[1] },
      player_two: { id: players[2], username: players[2], display_name: players[3] },
      bye_player: null,
      agreed_match_time_at: null,
      agreed_match_date: null,
      agreed_match_time_set_by_user_id: null
    });
    return scheduleEnvelope({
      rounds: [
        { id: "round-1", round_number: 1, label: "Week 1", round_start_date: "2026-06-06" },
        { id: "round-2", round_number: 2, label: "Week 2", round_start_date: "2026-06-13" },
        { id: "round-3", round_number: 3, label: "Week 3", round_start_date: "2026-06-20" }
      ],
      matches: [
        match("match-1", 1, "2026-06-06", "completed", ["user-1", "Commissioner", "user-2", "Ember Mage"]),
        match("match-2", 2, "2026-06-13", weekTwoStatus, ["user-1", "Commissioner", "user-3", "Draft Fan"]),
        match("match-3", 3, "2026-06-20", "scheduled", ["user-2", "Ember Mage", "user-3", "Draft Fan"])
      ]
    });
  }

  it.each([
    // Tuesday of Week 2: Week 2 is still open and Week 3 hasn't started.
    { now: "2026-06-16T16:00:00Z", offsetSeconds: 0 },
    // 11:59 PM Friday in New York, the last minute of Week 2.
    { now: "2026-06-20T03:59:00Z", offsetSeconds: 0 }
  ])("collapses playoff prep before the last week, with only open and future matches ($now)", async ({ now, offsetSeconds }) => {
    // Only Date is faked, so Testing Library's polling keeps running.
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    window.localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(offsetSeconds));
    globalThis.fetch = playoffPrepFetchMock("scheduled") as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    expect(await within(panel).findByText("Opens in Week 3 (Sat, Jun 20). Nothing to do yet.")).toBeTruthy();
    expect(within(panel).queryByText(/needs? a result/)).toBeNull();
    expect(within(panel).queryByRole("table", { name: "Seed preview" })).toBeNull();
  });

  it.each([
    // New York midnight: Week 3 starts and Week 2's window has closed.
    { now: "2026-06-20T04:00:00Z", offsetSeconds: 0 },
    // The sandbox clock runs an hour ahead, so New York midnight has already passed.
    { now: "2026-06-20T03:00:00Z", offsetSeconds: 3600 }
  ])("names only overdue matches from the last week on ($now, sandbox offset $offsetSeconds s)", async ({ now, offsetSeconds }) => {
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    window.localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(offsetSeconds));
    globalThis.fetch = playoffPrepFetchMock("scheduled") as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    // Week 2's unconfirmed match counts; Week 3's is still open and doesn't.
    expect(await within(panel).findByText("1 match needs a result")).toBeTruthy();
    expect(within(panel).getByText("Week 2: Commissioner vs Draft Fan has no result.")).toBeTruthy();
    expect(within(panel).getAllByRole("button", { name: /^Open match / }).map((button) => button.getAttribute("aria-label"))).toEqual([
      "Open match Commissioner vs Draft Fan"
    ]);
    expect(within(panel).queryByText(/Ember Mage vs Draft Fan/)).toBeNull();
    expect((within(panel).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("raises no alarm in the last week while only that week's matches are open", async () => {
    // Tuesday of Week 3.
    vi.useFakeTimers({ now: new Date("2026-06-23T16:00:00Z"), toFake: ["Date"] });
    globalThis.fetch = playoffPrepFetchMock("completed") as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    // The schedule has loaded before the all-clear is read.
    expect(await within(panel).findByText("2 final / 3 total")).toBeTruthy();
    expect(within(panel).getByText("No overdue matches")).toBeTruthy();
    expect(within(panel).queryByText(/match(es)? needs? a result/)).toBeNull();
    expect(within(panel).queryByRole("button", { name: /^Open match / })).toBeNull();
    // The bracket still needs every match closed.
    expect((within(panel).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("gives no all-clear while the schedule is loading, until it arrives", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-23T16:00:00Z"), toFake: ["Date"] });
    let answerSchedule: (response: Response) => void = () => undefined;
    const pendingSchedule = new Promise<Response>((resolve) => {
      answerSchedule = resolve;
    });
    globalThis.fetch = playoffPrepFetchMock("completed", pendingSchedule) as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    expect(await within(panel).findByText("Loading schedule…")).toBeTruthy();
    expect(within(panel).queryByText("No overdue matches")).toBeNull();
    expect(within(panel).queryByText("Ready for approval review")).toBeNull();
    expect((within(panel).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement).disabled).toBe(true);

    answerSchedule(playoffPrepSchedule("completed"));
    expect(await within(panel).findByText("No overdue matches")).toBeTruthy();
  });

  it("gives no all-clear when the schedule can't be loaded", async () => {
    vi.useFakeTimers({ now: new Date("2026-06-23T16:00:00Z"), toFake: ["Date"] });
    globalThis.fetch = playoffPrepFetchMock(
      "completed",
      jsonResponse({ error: { code: "internal_error", message: "Internal error." } }, { status: 500 })
    ) as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText("The schedule couldn't be loaded.")).toBeTruthy();
    const panel = screen.getByLabelText("Playoff closeout and prep");
    expect(within(panel).getByText("Schedule unavailable")).toBeTruthy();
    expect(within(panel).queryByText("No overdue matches")).toBeNull();
    expect(within(panel).queryByText("Ready for approval review")).toBeNull();
    expect((within(panel).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens playoff prep when the page regains focus after New York midnight", async () => {
    // 11:59 PM Friday in New York, the last minute of Week 2.
    vi.useFakeTimers({ now: new Date("2026-06-20T03:59:00Z"), toFake: ["Date"] });
    const fetchMock = playoffPrepFetchMock("scheduled");
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByText("Opens in Week 3 (Sat, Jun 20). Nothing to do yet.")).toBeTruthy();
    // Every load has answered, so nothing but the focus renders the page again.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    await act(async () => undefined);

    vi.setSystemTime(new Date("2026-06-20T04:00:00Z"));
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    const panel = screen.getByLabelText("Playoff closeout and prep");
    expect(await within(panel).findByText("1 match needs a result")).toBeTruthy();
    expect(within(panel).getByText("Week 2: Commissioner vs Draft Fan has no result.")).toBeTruthy();
  });

  it("generates a playoff bracket from the closeout panel and opens the draft playoff route", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "playoffs.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 8",
          members: [
            {
              user: { id: "user-1", username: "commish", display_name: "Commissioner" },
              position: 1,
              match_record: "2-0",
              total_card_pool_count: 52
            },
            {
              user: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              position: 2,
              match_record: "1-1",
              total_card_pool_count: 48
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        scheduleEnvelope({
          matches: [
            {
              id: "match-1",
              round_number: 3,
              round_label: "Week 3",
              round_start_date: "2026-07-18",
              status: "completed",
              is_bye: false,
              is_main_table: false,
              player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
              player_two: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              bye_player: null,
              agreed_match_time_at: null,
              agreed_match_date: null,
              agreed_match_time_set_by_user_id: null
            }
          ]
        })
      )
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(playoffBracketEnvelope("draft"))
      .mockResolvedValueOnce(seasonEnvelope({
        active_participant_count: 2,
        current_user_role: "commissioner",
        lifecycle_phase: "regular_season",
        status: "active"
      }))
      .mockResolvedValueOnce(participantsResponse())
      .mockResolvedValueOnce(playoffBracketEnvelope("draft"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    await waitFor(() => {
      expect(within(panel).getByText("Ready for approval review")).toBeTruthy();
      expect((within(panel).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(within(panel).getByRole("button", { name: "Generate playoff bracket" }));
    await fireConfirmStep("Generate playoff bracket");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/playoffs/generate",
        expect.objectContaining({
          body: JSON.stringify({}),
          method: "POST"
        })
      );
    });
    expect(await screen.findByRole("heading", { name: "Seed order" })).toBeTruthy();
    // The bracket page says it worked (#361).
    expect(await screen.findByText("Playoff bracket generated.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Approve and publish" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Approve playoffs & complete the regular season" })).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        9,
        "/api/v1/seasons/season-1/playoffs/bracket-1",
        expect.objectContaining({ credentials: "include" })
      );
    });
  });

  function closeoutPanelFetchMock(currentBracket: Response) {
    return vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "playoffs.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 8",
          members: []
        })
      )
      .mockResolvedValueOnce(scheduleEnvelope({ matches: [] }))
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(currentBracket);
  }

  it.each([
    ["draft", true],
    ["published", false]
  ] as const)("offers Generate again for a %s bracket: %s", async (status, offered) => {
    globalThis.fetch = closeoutPanelFetchMock(playoffBracketEnvelope(status)) as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    expect(await within(panel).findByRole("button", { name: "Open playoff page" })).toBeTruthy();
    expect(within(panel).queryByRole("button", { name: "Generate again" }) !== null).toBe(offered);
  });

  it("generates a draft bracket again after a confirmation and opens the new bracket", async () => {
    const fetchMock = closeoutPanelFetchMock(playoffBracketEnvelope("draft"))
      .mockResolvedValueOnce(playoffBracketEnvelope("draft", "bracket-2"))
      .mockResolvedValueOnce(seasonEnvelope({
        active_participant_count: 2,
        current_user_role: "commissioner",
        lifecycle_phase: "regular_season",
        status: "active"
      }))
      .mockResolvedValueOnce(participantsResponse())
      .mockResolvedValueOnce(playoffBracketEnvelope("draft", "bracket-2"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const panel = await screen.findByLabelText("Playoff closeout and prep");
    fireEvent.click(await within(panel).findByRole("button", { name: "Generate again" }));
    const dialog = screen.getByRole("dialog", { name: "Generate the bracket again" });
    expect(within(dialog).getByText(/hand-made seed order is replaced/i)).toBeTruthy();
    expect(
      within(dialog).getByText(/agreed match times stay only where the same two players still meet in the same round/i)
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(5);

    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Generate again" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/playoffs/generate",
        expect.objectContaining({ body: JSON.stringify({}), method: "POST" })
      );
    });
    expect(await screen.findByRole("heading", { name: "Seed order" })).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        9,
        "/api/v1/seasons/season-1/playoffs/bracket-2",
        expect.objectContaining({ credentials: "include" })
      );
    });
  });

  it.each([
    { kind: "Current", season: { lifecycle_phase: "regular_season", status: "active" } },
    { kind: "Upcoming", season: { lifecycle_phase: "preseason", status: "scheduled" } }
  ])("cancels a $kind season from Manage season after two confirmations (#678)", async ({ kind, season }) => {
    const cancels = [
      jsonResponse({ error: { code: "season_locked", message: "This season cannot be canceled now." } }, { status: 409 }),
      new Response(null, { status: 204 })
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]);
      }
      if (url.endsWith("/seasons/season-1/cancel")) {
        return cancels.shift()!;
      }
      if (url.includes("/seasons/commissioner/dashboard")) {
        return commissionerDashboardResponse();
      }
      if (url.endsWith("/seasons/season-1")) {
        return seasonEnvelope({ ...season, name: "Test Season" });
      }
      if (url.includes("/seasons/season-1/participants")) {
        return participantsResponse();
      }
      return jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    const cancelSeason = await screen.findByRole("button", { name: "Cancel season" });
    // Each text names what the cancel deletes, the season decks and Vault cards too (#910).
    const deletesDecksAndVaultCards = /season decks.*the season's cards in players' Vaults/;
    expect(cancelSeason.closest(".psl-commissioner-danger-zone")?.textContent).toMatch(deletesDecksAndVaultCards);
    fireEvent.click(cancelSeason);
    const firstDialog = screen.getByRole("dialog", { name: `Cancel ${kind} Season` });
    expect(within(firstDialog).getByText(/cancel and delete/i)).toBeTruthy();
    expect(firstDialog.textContent).toMatch(deletesDecksAndVaultCards);
    fireEvent.click(within(firstDialog).getByRole("button", { name: "Continue" }));

    const finalDialog = screen.getByRole("dialog", { name: `Cancel ${kind} Season Permanently` });
    expect(within(finalDialog).getByText("This can't be undone in the app.")).toBeTruthy();
    expect(finalDialog.textContent).toMatch(deletesDecksAndVaultCards);
    const confirm = within(finalDialog).getByRole("button", { name: "Cancel and delete season" });
    expect(confirm.className).toContain("is-danger");
    fireEvent.click(confirm);
    // A failure stays in the dialog with the error (#361).
    expect(await within(finalDialog).findByText("This season cannot be canceled now.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: /Permanently/ })).toBeTruthy();
    fireEvent.click(confirm);

    expect(await screen.findByText(`${kind} season canceled.`)).toBeTruthy();
    expect(await screen.findByText("No active season")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/cancel",
      expect.objectContaining({ method: "POST" })
    );
  });

  const cancelSeasonPages = [
    { label: "Current", path: "/commissioner/seasons/season-1/manage" },
    { label: "Upcoming", path: "/commissioner/upcoming-seasons" }
  ];

  // The cancel request stays unanswered until the test answers it.
  async function renderCancelSeasonPage(
    { label, path }: (typeof cancelSeasonPages)[number],
    season: Record<string, unknown> = {}
  ) {
    const cancel = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]);
      }
      if (url.endsWith("/seasons/season-1")) {
        return seasonEnvelope({ lifecycle_phase: "regular_season", status: "active", ...season });
      }
      if (url.includes("/seasons/season-1/participants")) {
        return participantsResponse();
      }
      if (url.includes("/seasons/commissioner/upcoming")) {
        return upcomingListResponse([
          seasonDetail({
            active_participant_count: 1,
            lifecycle_phase: "scheduled",
            name: "Upcoming Season",
            status: "scheduled",
            ...season
          })
        ]);
      }
      if (url.endsWith("/seasons/season-1/cancel")) {
        return cancel.promise;
      }
      if (url.endsWith("/seasons/season-1/settings")) {
        // A save answers the season as a read does, can_cancel too (#910).
        const answered =
          label === "Upcoming"
            ? { active_participant_count: 1, lifecycle_phase: "scheduled", name: "Upcoming Season", status: "scheduled" }
            : { lifecycle_phase: "regular_season", status: "active" };
        return seasonEnvelope({ ...answered, participant_limit: 9, ...season });
      }
      return jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const cancelRequests = () => fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/cancel")).length;
    const user = userEvent.setup();
    const openFirstStep = async () => {
      await user.click(await screen.findByRole("button", { name: "Cancel season" }));
      expect(screen.getByRole("dialog", { name: `Cancel ${label} Season` })).toBeTruthy();
    };
    const finalStep = () => screen.getByRole("dialog", { name: `Cancel ${label} Season Permanently` });

    renderAt(path);
    if (label === "Upcoming") {
      await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    }
    return { cancel, cancelRequests, finalStep, openFirstStep, user };
  }

  it.each(cancelSeasonPages)("shows no Cancel season on $label once the season has results or Weekly Adds (#910)", async (page) => {
    await renderCancelSeasonPage(page, { can_cancel: false });

    // The rest of the season's actions are there.
    expect(
      await screen.findByRole("button", { name: page.label === "Upcoming" ? "Edit settings" : "Archive" })
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel season" })).toBeNull();
    expect(document.querySelector(".psl-commissioner-danger-zone")).toBeNull();
  });

  // The page keeps the save's answer, which offers Cancel as a read does (#910).
  it.each(cancelSeasonPages)("keeps Cancel season on $label after a settings save (#910)", async (page) => {
    const { user } = await renderCancelSeasonPage(page);
    const upcoming = page.label === "Upcoming";
    if (upcoming) {
      await user.click(await screen.findByRole("button", { name: "Edit settings" }));
    }
    await user.selectOptions(await screen.findByLabelText("Participant limit"), "9");
    if (upcoming) {
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
      await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    } else {
      await user.click(screen.getByRole("button", { name: "Save settings" }));
      await confirmStep(user, "Save settings");
    }

    expect(await screen.findByText(upcoming ? "Upcoming season settings saved." : "Season settings saved.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel season" })).toBeTruthy();
  });

  it.each(cancelSeasonPages)("keeps the season on Escape at both steps of Cancel $label Season (#729)", async (page) => {
    const { cancel, cancelRequests, finalStep, openFirstStep, user } = await renderCancelSeasonPage(page);
    const openFinalStep = async () => {
      await openFirstStep();
      await user.click(screen.getByRole("button", { name: "Continue" }));
      return finalStep();
    };
    const escapeCloses = async () => {
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
    };

    await openFirstStep();
    await escapeCloses();
    await openFinalStep();
    await escapeCloses();
    // Back is gone at the first step; the focus stays in the dialog, so Escape still works.
    await openFinalStep();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("dialog", { name: `Cancel ${page.label} Season` })).toBe(document.activeElement);
    await escapeCloses();
    expect(cancelRequests()).toBe(0);

    const dialog = await openFinalStep();
    await user.click(within(dialog).getByRole("button", { name: "Cancel and delete season" }));
    // The buttons are off while it runs, which would drop the focus to the page in a browser.
    expect(document.activeElement).toBe(dialog);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBe(dialog);
    await answerLate(
      cancel.answer,
      jsonResponse({ error: { code: "season_locked", message: "This season cannot be canceled now." } }, { status: 409 })
    );
    expect(within(dialog).getByText("This season cannot be canceled now.")).toBeTruthy();
    await escapeCloses();
    expect(cancelRequests()).toBe(1);
  });

  // Continue and the final confirm can be the same button to the browser, so one long press could do both steps.
  it.each(cancelSeasonPages)("stops a held Enter at the final step of Cancel $label Season (#729)", async (page) => {
    const { cancelRequests, finalStep, openFirstStep, user } = await renderCancelSeasonPage(page);

    await openFirstStep();
    screen.getByRole("button", { name: "Continue" }).focus();
    await user.keyboard("{Enter>3/}");
    expect(document.activeElement).toBe(finalStep());
    expect(cancelRequests()).toBe(0);

    for (const name of ["Back", "Keep season", "Cancel and delete season"]) {
      await user.tab();
      expect(document.activeElement).toBe(within(finalStep()).getByRole("button", { name }));
    }
    await user.keyboard("{Enter}");
    expect(cancelRequests()).toBe(1);
  });

  it.each(cancelSeasonPages)("stops a double-click at the final step of Cancel $label Season (#729)", async (page) => {
    const { cancelRequests, finalStep, openFirstStep, user } = await renderCancelSeasonPage(page);

    await openFirstStep();
    await user.dblClick(screen.getByRole("button", { name: "Continue" }));
    expect(finalStep()).toBeTruthy();
    expect(cancelRequests()).toBe(0);

    await user.click(within(finalStep()).getByRole("button", { name: "Cancel and delete season" }));
    expect(cancelRequests()).toBe(1);
  });

  describe("the Dashboard's current week, disputes and load states (#723)", () => {
    const worf = { id: "user-1", username: "worf", display_name: "Worf" };
    const yar = { id: "user-2", username: "yar", display_name: "Yar" };
    const guinan = { id: "user-3", username: "guinan", display_name: "Guinan" };
    const SCHEDULE = "/api/v1/seasons/season-1/schedule";
    const STANDINGS = "/api/v1/seasons/season-1/standings";
    const PLAYOFFS = "/api/v1/seasons/season-1/playoffs";
    const DASHBOARD = "/api/v1/seasons/commissioner/dashboard";
    const weekTwoResult = "/api/v1/seasons/season-1/matches/match-2/result";
    const serverError = () =>
      jsonResponse({ error: { code: "internal_error", message: "Internal error." } }, { status: 500 });

    function currentDashboard(season: Record<string, unknown> = {}): Response {
      return commissionerDashboardResponse({
        focus: "current",
        season: seasonDetail({ lifecycle_phase: "regular_season", name: "Current Season", status: "active", ...season }),
        current_week_label: "Week 2"
      });
    }

    // Weeks run Saturday to Friday. Worf plays Yar in each, and Guinan has the bye.
    function threeWeeks(weekTwoStatus: string | null = null): Response {
      const match = (id: string, round: number, start: string, bye: boolean, resultStatus: string | null = null) => ({
        id,
        round_number: round,
        round_label: `Round ${round}`,
        round_start_date: start,
        status: "scheduled",
        is_bye: bye,
        is_main_table: false,
        player_one: bye ? null : worf,
        player_two: bye ? null : yar,
        bye_player: bye ? guinan : null,
        agreed_match_time_at: null,
        agreed_match_date: null,
        agreed_match_time_set_by_user_id: null,
        result_summary: resultStatus
          ? {
              status: resultStatus,
              winner_user_id: null,
              player_one_game_wins: null,
              player_two_game_wins: null,
              display_text: ""
            }
          : null
      });
      const starts = ["2026-06-06", "2026-06-13", "2026-06-20"];
      return scheduleEnvelope({
        rounds: starts.map((start, index) => ({
          id: `round-${index + 1}`,
          round_number: index + 1,
          label: `Round ${index + 1}`,
          round_start_date: start
        })),
        matches: starts.flatMap((start, index) => [
          match(`match-${index + 1}`, index + 1, start, false, index === 1 ? weekTwoStatus : null),
          match(`bye-${index + 1}`, index + 1, start, true)
        ]),
        participants: [worf, yar, guinan]
      });
    }

    // Worf (user-1) entered it and Yar (user-2) disputed it, unless the test names others.
    function disputedResult(
      matchId: string,
      { disputedAt = "2026-06-16T01:00:00Z", disputer = "user-2", entrant = "user-1" } = {}
    ): Response {
      const submission = (id: string, userId: string, kind: string, submittedAt: string) => ({
        id,
        user_id: userId,
        kind,
        winner_user_id: kind === "entry" ? userId : null,
        player_one_game_wins: kind === "entry" ? 2 : null,
        player_two_game_wins: kind === "entry" ? 1 : null,
        note: null,
        season_deck_id: null,
        season_deck_name: null,
        has_deck: false,
        submitted_deck: null,
        submitted_at: submittedAt,
        updated_at: submittedAt
      });
      return jsonResponse({
        locked_reason: null,
        player_one: null,
        player_two: null,
        result: {
          id: "result-1",
          match_id: matchId,
          status: "disputed",
          winner_user_id: null,
          player_one_game_wins: null,
          player_two_game_wins: null,
          attempt_number: 1,
          auto_confirm_at: null,
          resolved_by_user_id: null,
          resolved_at: null,
          resolution_source: null,
          submissions: [
            submission("entry-1", entrant, "entry", "2026-06-14T16:00:00Z"),
            // By default 9 PM Monday in New York, already Tuesday in UTC.
            submission("dispute-1", disputer, "dispute", disputedAt)
          ]
        }
      });
    }

    // Each path's answer is read at every request, so a test can change it. Wednesday of Week 2.
    function renderDashboard(answers: Record<string, () => Response | Promise<Response>> = {}) {
      vi.useFakeTimers({ now: new Date("2026-06-17T16:00:00Z"), toFake: ["Date"] });
      const routes: typeof answers = {
        // Schedule write for the main table toggle and Edit match (#728).
        "/api/v1/auth/me": () =>
          verifiedUserResponse(["season_settings.write", "season_lifecycle.write", "schedule.write"]),
        [DASHBOARD]: () => currentDashboard(),
        [SCHEDULE]: () => threeWeeks(),
        [STANDINGS]: () => standingsResponse(),
        [PLAYOFFS]: () =>
          jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 }),
        ...answers
      };
      const requests: string[] = [];
      globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
        const path = new URL(String(input), "http://localhost").pathname;
        requests.push(path);
        const answer = routes[path];
        return answer
          ? answer()
          : jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
      }) as unknown as typeof fetch;
      const user = userEvent.setup();
      const onPathChange = vi.fn<(path: string) => void>();
      renderAt("/commissioner", onPathChange);
      return {
        answers: routes,
        countOf: (path: string) => requests.filter((request) => request === path).length,
        onPathChange,
        user
      };
    }

    const scheduleSection = () => screen.findByLabelText("Current season schedule");
    const messageCenter = () => screen.findByRole("region", { name: "Message center" });

    it("opens the schedule on the current week, and Previous and Next move from there", async () => {
      const { user } = renderDashboard();

      const schedule = await scheduleSection();
      expect(await within(schedule).findByText(weekShown("Week 2 of 3"))).toBeTruthy();
      expect(within(schedule).getByText(weekShown("Week 2 of 3")).textContent).toBe("Week 2 of 3 · Jun 13 – Jun 19");
      await user.click(within(schedule).getByRole("button", { name: "Previous week" }));
      expect(within(schedule).getByText(weekShown("Week 1 of 3"))).toBeTruthy();
      await user.click(within(schedule).getByRole("button", { name: "Next week" }));
      await user.click(within(schedule).getByRole("button", { name: "Next week" }));
      expect(within(schedule).getByText(weekShown("Week 3 of 3"))).toBeTruthy();
    });

    it("offers no Open match on a bye", async () => {
      renderDashboard();

      const schedule = await scheduleSection();
      const byeRow = (await within(schedule).findByRole("rowheader", { name: "Guinan has a bye" })).closest("tr")!;
      expect(within(byeRow).queryByRole("button")).toBeNull();
      expect(within(schedule).getByRole("button", { name: "Open match Worf vs Yar" })).toBeTruthy();
    });

    it("lists a disputed match in the Message center with who disputed it, and opens it", async () => {
      const { countOf, onPathChange, user } = renderDashboard({
        [SCHEDULE]: () => threeWeeks("dispute"),
        [weekTwoResult]: () => disputedResult("match-2")
      });

      const center = await messageCenter();
      const disputes = await within(center).findByRole("button", { name: "Disputes · 1" });
      expect(disputes.getAttribute("aria-pressed")).toBe("true");
      const row = within(center).getByRole("listitem");
      expect(within(row).getByText("Disputed")).toBeTruthy();
      expect(within(row).getByText("Week 2 · Worf vs Yar")).toBeTruthy();
      expect(await within(row).findByText("Yar disputed the result Worf entered · Mon, Jun 15")).toBeTruthy();
      expect(
        within(center).getByText(
          "Resolve it on the match page: Resolve with a player's submission, Save corrected result, Record forfeit or Reset result."
        )
      ).toBeTruthy();
      expect(countOf(weekTwoResult)).toBe(1);

      await user.click(within(row).getByRole("button", { name: "Open match Worf vs Yar" }));
      await waitFor(() =>
        expect(onPathChange).toHaveBeenLastCalledWith("/seasons/season-1/matches/match-2?from=commissioner")
      );
    });

    it("keeps a disputed match listed when its main table is set and cleared", async () => {
      const mainTable = `${SCHEDULE}/matches/match-2/main-table`;
      const { answers, countOf, user } = renderDashboard({
        [SCHEDULE]: () => threeWeeks("dispute"),
        [weekTwoResult]: () => disputedResult("match-2")
      });
      // As the server answers: the match, always without its result summary.
      const answerMainTable = async (isMainTable: boolean) => {
        const { schedule } = (await threeWeeks().json()) as { schedule: { matches: { id: string }[] } };
        const match = schedule.matches.find(({ id }) => id === "match-2");
        return jsonResponse({ match: { ...match, is_main_table: isMainTable } });
      };

      const center = await messageCenter();
      await within(center).findByText("Yar disputed the result Worf entered · Mon, Jun 15");
      const row = within(center).getByRole("listitem");
      const checkbox = within(await scheduleSection()).getByRole("switch", {
        name: "Main table Worf vs Yar"
      }) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);

      for (const [isMainTable, step, success] of [
        [true, "Set main table", "Main table updated."],
        [false, "Clear main table", "Main table cleared."]
      ] as const) {
        answers[mainTable] = () => answerMainTable(isMainTable);
        await user.click(checkbox);
        await confirmStep(user, step);

        expect(await screen.findByText(success)).toBeTruthy();
        expect(checkbox.checked).toBe(isMainTable);
        expect(within(center).getByRole("button", { name: "Disputes · 1" })).toBeTruthy();
        expect(within(center).getByRole("listitem")).toBe(row);
        expect(within(row).getByText("Week 2 · Worf vs Yar")).toBeTruthy();
        expect(within(row).getByRole("button", { name: "Open match Worf vs Yar" })).toBeTruthy();
      }
      expect(countOf(mainTable)).toBe(2);
      for (const path of [DASHBOARD, SCHEDULE, weekTwoResult]) {
        expect(countOf(path)).toBe(1);
      }
    });

    it("lists a disputed playoff match by its round's name, without the line when its result can't load", async () => {
      const bracket = (await playoffBracketEnvelope("published").json()) as {
        playoff_bracket: { matches: Record<string, unknown>[] };
      };
      bracket.playoff_bracket.matches[0].result_status = "dispute";
      const { countOf, onPathChange, user } = renderDashboard({
        [PLAYOFFS]: () => jsonResponse(bracket),
        "/api/v1/seasons/season-1/matches/match-5/result": serverError
      });

      const center = await messageCenter();
      expect(await within(center).findByRole("button", { name: "Disputes · 1" })).toBeTruthy();
      const row = within(center).getByRole("listitem");
      expect(within(row).getByText("Semifinal · Worf vs Yar")).toBeTruthy();
      await waitFor(() => expect(countOf("/api/v1/seasons/season-1/matches/match-5/result")).toBe(1));
      expect(within(row).queryByText(/disputed the result/)).toBeNull();

      // The match's page, not the bracket slot's (playoff-match-1).
      await user.click(within(row).getByRole("button", { name: "Open match Worf vs Yar" }));
      await waitFor(() =>
        expect(onPathChange).toHaveBeenLastCalledWith("/seasons/season-1/matches/match-5?from=commissioner")
      );
    });

    it("says when nothing is disputed, and that Ask a commissioner isn't built yet", async () => {
      const { user } = renderDashboard();

      const center = await messageCenter();
      expect(await within(center).findByRole("button", { name: "Disputes · 0" })).toBeTruthy();
      expect(within(center).getByText("No disputed matches.")).toBeTruthy();
      expect(within(center).queryByText(/Resolve it on the match page/)).toBeNull();

      const ask = within(center).getByRole("button", { name: "Ask a commissioner · 0" });
      expect(ask.getAttribute("aria-pressed")).toBe("false");
      await user.click(ask);
      expect(ask.getAttribute("aria-pressed")).toBe("true");
      expect(within(center).getByText("Ask a commissioner isn't built yet.")).toBeTruthy();
      expect(within(center).queryByRole("button", { name: "Reply" })).toBeNull();
      expect(within(center).queryByRole("button", { name: "Mark addressed" })).toBeNull();
      expect(screen.queryByLabelText("Selected message")).toBeNull();
    });

    it.each([
      // Nothing has been played, so none is the truth.
      { focus: "upcoming", text: "No disputed matches.", toggle: "Disputes · 0" },
      // Its schedule isn't loaded here, so the count is unknown.
      {
        focus: "latest_completed",
        text: "This season is over. Open the season to see its matches.",
        toggle: "Disputes"
      }
    ])("shows $toggle for a season in focus as $focus, without loading its schedule", async ({ focus, text, toggle }) => {
      const { countOf } = renderDashboard({
        [DASHBOARD]: () => commissionerDashboardResponse({ focus, season: seasonDetail({ name: "Other Season" }) })
      });

      const center = await messageCenter();
      expect(within(center).getByRole("button", { name: toggle })).toBeTruthy();
      expect(within(center).getByText(text)).toBeTruthy();
      expect(within(center).queryByRole("status")).toBeNull();
      expect(countOf(SCHEDULE)).toBe(0);
    });

    it("counts no disputes for a season without a published schedule", async () => {
      const notFound = () =>
        jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 });
      renderDashboard({ [SCHEDULE]: notFound, "/api/v1/seasons/season-1/schedule/draft/validation": notFound });

      expect(await within(await scheduleSection()).findByText("This season has no schedule yet.")).toBeTruthy();
      expect(within(await messageCenter()).getByRole("button", { name: "Disputes · 0" })).toBeTruthy();
    });

    it("says the standings, schedule and disputes are loading, with no count and no empty text", async () => {
      const pendingSchedule = deferredResponse();
      const pendingStandings = deferredResponse();
      renderDashboard({ [SCHEDULE]: () => pendingSchedule.promise, [STANDINGS]: () => pendingStandings.promise });

      const schedule = await scheduleSection();
      const standings = screen.getByLabelText("Current season standings");
      const center = await messageCenter();
      expect(within(schedule).getByRole("status").textContent).toBe("Loading schedule…");
      expect(within(schedule).queryByText("Schedule pending.")).toBeNull();
      expect(within(standings).getByRole("status").textContent).toBe("Loading standings…");
      expect(within(standings).queryByText("No standings yet.")).toBeNull();
      expect(within(center).getByRole("status").textContent).toBe("Loading disputed matches…");
      expect(within(center).getByRole("button", { name: "Disputes" })).toBeTruthy();

      await answerLate(pendingSchedule.answer, threeWeeks());
      await answerLate(pendingStandings.answer, jsonResponse({ standings: [] }));
      expect(within(schedule).getByText(weekShown("Week 2 of 3"))).toBeTruthy();
      expect(within(standings).getByText("No standings yet.")).toBeTruthy();
      expect(within(center).getByRole("button", { name: "Disputes · 0" })).toBeTruthy();
      for (const section of [schedule, standings, center]) {
        expect(within(section).queryByRole("status")).toBeNull();
      }
    });

    it.each(["schedule", "message center"])(
      "shows a failed schedule with Try again in the %s, without Schedule pending or a count",
      async (place) => {
        const { answers, countOf, user } = renderDashboard({ [SCHEDULE]: serverError });

        const schedule = await scheduleSection();
        const center = await messageCenter();
        expect(await within(schedule).findByText("The schedule couldn't be loaded.")).toBeTruthy();
        expect(within(schedule).queryByText("Schedule pending.")).toBeNull();
        expect(within(schedule).queryByText("Loading schedule…")).toBeNull();
        expect(within(center).getByText("The schedule couldn't be loaded.")).toBeTruthy();
        expect(within(center).getByRole("button", { name: "Disputes" })).toBeTruthy();
        expect(within(center).queryByText("No disputed matches.")).toBeNull();

        answers[SCHEDULE] = () => threeWeeks();
        await user.click(
          within(place === "schedule" ? schedule : center).getByRole("button", { name: "Try again" })
        );
        expect(await within(schedule).findByText(weekShown("Week 2 of 3"))).toBeTruthy();
        expect(within(center).getByRole("button", { name: "Disputes · 0" })).toBeTruthy();
        expect(screen.queryByText("The schedule couldn't be loaded.")).toBeNull();
        expect(countOf(SCHEDULE)).toBe(2);
        // The rest of the page stays as it was.
        expect(countOf(STANDINGS)).toBe(1);
      }
    );

    it("counts no disputes while the playoff bracket is unknown, and Try again loads only that", async () => {
      const { answers, countOf, user } = renderDashboard({ [PLAYOFFS]: serverError });

      const center = await messageCenter();
      expect(await within(center).findByText("The playoff status couldn't be loaded.")).toBeTruthy();
      expect(within(center).getByRole("button", { name: "Disputes" })).toBeTruthy();
      expect(within(await scheduleSection()).getByText(weekShown("Week 2 of 3"))).toBeTruthy();

      answers[PLAYOFFS] = () => playoffBracketEnvelope("published");
      await user.click(within(center).getByRole("button", { name: "Try again" }));
      expect(await within(center).findByRole("button", { name: "Disputes · 0" })).toBeTruthy();
      expect(screen.queryByText("The playoff status couldn't be loaded.")).toBeNull();
      expect(countOf(SCHEDULE)).toBe(1);
    });

    it("offers no Generate playoff bracket while the bracket is unknown, until Try again finds none", async () => {
      const { schedule } = (await threeWeeks().json()) as { schedule: { matches: object[] } };
      const closed = {
        schedule: { ...schedule, matches: schedule.matches.map((match) => ({ ...match, status: "completed" })) }
      };
      const { answers, user } = renderDashboard({ [PLAYOFFS]: serverError, [SCHEDULE]: () => jsonResponse(closed) });

      const prep = await screen.findByRole("region", { name: "Playoff closeout and prep" });
      const center = await messageCenter();
      expect(await within(prep).findByText("Ready for approval review")).toBeTruthy();
      expect(await within(prep).findByRole("table", { name: "Seed preview" })).toBeTruthy();
      expect(await within(center).findByText("The playoff status couldn't be loaded.")).toBeTruthy();
      const generate = within(prep).getByRole("button", { name: "Generate playoff bracket" }) as HTMLButtonElement;
      expect(generate.disabled).toBe(true);
      expect(describedByText(generate)).toBe("The playoff status couldn't be loaded. Try again in the Message center.");

      answers[PLAYOFFS] = () =>
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 });
      await user.click(within(center).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(generate.disabled).toBe(false));
      expect(describedByText(generate)).toBe("");
    });

    it("shows failed standings with Try again, which loads only them", async () => {
      const { answers, countOf, user } = renderDashboard({ [STANDINGS]: serverError });

      const standings = await screen.findByLabelText("Current season standings");
      expect(await within(standings).findByText("The standings couldn't be loaded.")).toBeTruthy();
      expect(within(standings).queryByText("No standings yet.")).toBeNull();

      answers[STANDINGS] = () => standingsResponse();
      await user.click(within(standings).getByRole("button", { name: "Try again" }));
      expect(await within(standings).findByRole("table")).toBeTruthy();
      expect(within(standings).queryByText("The standings couldn't be loaded.")).toBeNull();
      expect(countOf(SCHEDULE)).toBe(1);
    });

    it("shows a failed dashboard with Try again, which loads it again and keeps the focus on it", async () => {
      const { answers, countOf, user } = renderDashboard({ [DASHBOARD]: serverError });

      const alert = (await screen.findByText("The Commissioner dashboard couldn't be loaded.")).closest('[role="alert"]');
      answers[DASHBOARD] = () => currentDashboard();
      await user.click(within(alert as HTMLElement).getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("heading", { name: "Current Season" })).toBeTruthy();
      expect(screen.queryByText("The Commissioner dashboard couldn't be loaded.")).toBeNull();
      expect(countOf(DASHBOARD)).toBe(2);
      expect(document.activeElement).toBe(screen.getByRole("region", { name: "Commissioner Dashboard" }));
    });

    it("draws the Message center as the mockup's panel, tabs, row and foot", async () => {
      renderDashboard({
        [SCHEDULE]: () => threeWeeks("dispute"),
        [weekTwoResult]: () => disputedResult("match-2")
      });

      const center = await messageCenter();
      const row = await within(center).findByRole("listitem");
      const line = await within(row).findByText(/^Yar disputed/);
      const style = (element: Element, property: string | string[]) => browserCascadedValue(element, property);
      // .panel and .phead with .ph3, and .seg2 at the head's end.
      expect(style(center, "border-radius")).toBe("var(--radius-panel)");
      expect(style(center, ["margin", "margin-bottom"])).toBe("0");
      expect(style(within(center).getByRole("heading", { name: "Message center" }), "font-size")).toBe("0.9375rem");
      const tabs = within(center).getByRole("group", { name: "Message center view" });
      expect(style(tabs, "margin-left")).toBe("auto");
      expect(style(within(tabs).getByRole("button", { name: "Disputes · 1" }), "min-block-size")).toBe("1.75rem");
      // .vrow: 13px text with a muted 12px line, 9px by 14px of padding.
      expect(style(row, "padding")).toBe("0.5625rem 0.875rem");
      expect(style(row, "gap")).toBe("0.625rem");
      expect(style(row, "font-size")).toBe("0.8125rem");
      expect(style(line, "font-size")).toBe("0.75rem");
      expect(style(line, "color")).toBe("var(--psl-text-muted)");
      // .rchip.bad, .btn.sm and .tfoot.
      expect(within(row).getByText("Disputed").className).toBe("psl-season-status is-bad");
      expect(style(within(row).getByRole("button"), "min-block-size")).toBe("1.875rem");
      expect(style(within(center).getByText(/^Resolve it on the match page/), "font-size")).toBe("0.78125rem");
    });

    // #943: the dashboard loads its schedule, standings and bracket again, in place, when the commissioner comes back.
    describe("back to the tab (#943)", () => {
      // A reload after a return can take longer than Testing Library's 1 s default on a CI runner.
      const RELOAD_WAIT = { timeout: 3_000 };

      function returnToTab() {
        vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
        act(() => {
          window.dispatchEvent(new Event("focus"));
          document.dispatchEvent(new Event("visibilitychange"));
        });
      }

      it("lists a dispute entered while the tab was away, with the schedule and its week kept in place", async () => {
        const { answers, countOf, user } = renderDashboard({ [weekTwoResult]: () => disputedResult("match-2") });
        const center = await messageCenter();
        expect(await within(center).findByRole("button", { name: "Disputes · 0" })).toBeTruthy();
        const schedule = await scheduleSection();
        expect(await within(schedule).findByText(weekShown("Week 2 of 3"))).toBeTruthy();
        await user.click(within(schedule).getByRole("button", { name: "Previous week" }));
        expect(within(schedule).getByText(weekShown("Week 1 of 3"))).toBeTruthy();
        expect(countOf(SCHEDULE)).toBe(1);

        // Yar disputed Worf's Week 2 result meanwhile. The new schedule is held, to see the page while it is out.
        const held: Array<() => void> = [];
        answers[SCHEDULE] = () => new Promise<Response>((resolve) => held.push(() => resolve(threeWeeks("dispute"))));
        returnToTab();
        await waitFor(() => expect(held.length).toBeGreaterThan(0), RELOAD_WAIT);
        await act(async () => undefined);

        // Nothing empties while the reload is out.
        expect(within(schedule).getByText(weekShown("Week 1 of 3"))).toBeTruthy();
        expect(within(center).getByRole("button", { name: "Disputes · 0" })).toBeTruthy();
        expect(within(screen.getByLabelText("Current season standings")).getByText("Ember Mage")).toBeTruthy();

        await act(async () => held.forEach((answer) => answer()));
        expect(await within(center).findByRole("button", { name: "Disputes · 1" }, RELOAD_WAIT)).toBeTruthy();
        expect(await within(center).findByText("Yar disputed the result Worf entered · Mon, Jun 15")).toBeTruthy();
        // The week the commissioner was on stays.
        expect(within(schedule).getByText(weekShown("Week 1 of 3"))).toBeTruthy();
        expect(countOf(STANDINGS)).toBeGreaterThan(1);
        expect(countOf(PLAYOFFS)).toBeGreaterThan(1);
        // The dashboard's own summary loads once per visit.
        expect(countOf(DASHBOARD)).toBe(1);
      });

      it("keeps an open match edit as it is, and loads nothing under it", async () => {
        const { countOf, user } = renderDashboard();
        const schedule = await scheduleSection();
        expect(await within(schedule).findByText(weekShown("Week 2 of 3"))).toBeTruthy();
        // Edit match shows on weeks that haven't started: Week 3.
        await user.click(within(schedule).getByRole("button", { name: "Next week" }));
        await user.click(within(schedule).getByRole("button", { name: "Edit match Worf vs Yar" }));
        const playerOne = within(schedule).getByLabelText("Player one") as HTMLSelectElement;
        fireEvent.change(playerOne, { target: { value: "user-3" } });
        expect(playerOne.value).toBe("user-3");
        await act(async () => undefined);
        const loads = () => [SCHEDULE, STANDINGS, PLAYOFFS].map(countOf);
        const loadsBefore = loads();

        returnToTab();
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
        });

        expect(within(schedule).getByLabelText("Player one")).toBe(playerOne);
        expect(playerOne.value).toBe("user-3");
        expect(loads()).toEqual(loadsBefore);
      });

      // The published schedule as the server has it now, with this match changed.
      async function scheduleMatch(matchId: string, changes: Record<string, unknown>) {
        const { schedule } = (await threeWeeks().json()) as { schedule: { matches: { id: string }[] } };
        return { ...schedule.matches.find(({ id }) => id === matchId), ...changes };
      }

      // The return's schedule read, from before the change below, is held until the test answers it.
      async function holdReturnRead(answers: ReturnType<typeof renderDashboard>["answers"]) {
        const held: Array<() => void> = [];
        answers[SCHEDULE] = () => new Promise<Response>((resolve) => held.push(() => resolve(threeWeeks())));
        returnToTab();
        await waitFor(() => expect(held.length).toBeGreaterThan(0), RELOAD_WAIT);
        return () => act(async () => held.forEach((answer) => answer()));
      }

      it("keeps a match edit saved while the return's older schedule read was out", async () => {
        const { answers, user } = renderDashboard();
        const schedule = await scheduleSection();
        expect(await within(schedule).findByText(weekShown("Week 2 of 3"))).toBeTruthy();
        const answerRead = await holdReturnRead(answers);

        const saved = await scheduleMatch("match-3", { player_one: guinan });
        answers[`${SCHEDULE}/matches/match-3`] = () => jsonResponse({ match: saved });
        await user.click(within(schedule).getByRole("button", { name: "Next week" }));
        await user.click(within(schedule).getByRole("button", { name: "Edit match Worf vs Yar" }));
        fireEvent.change(within(schedule).getByLabelText("Player one"), { target: { value: "user-3" } });
        await user.click(within(schedule).getByRole("button", { name: "Save match" }));
        await confirmStep(user, "Save match");
        expect(await screen.findByText("Match updated.")).toBeTruthy();
        expect(within(schedule).getByRole("button", { name: "Edit match Guinan vs Yar" })).toBeTruthy();

        await answerRead();
        expect(within(schedule).getByRole("button", { name: "Edit match Guinan vs Yar" })).toBeTruthy();
        expect(within(schedule).queryByRole("button", { name: "Edit match Worf vs Yar" })).toBeNull();
      });

      it("keeps a main table set while the return's older schedule read was out", async () => {
        const { answers, user } = renderDashboard();
        const schedule = await scheduleSection();
        const checkbox = (await within(schedule).findByRole("switch", { name: "Main table Worf vs Yar" })) as HTMLInputElement;
        expect(checkbox.checked).toBe(false);
        const answerRead = await holdReturnRead(answers);

        const saved = await scheduleMatch("match-2", { is_main_table: true });
        answers[`${SCHEDULE}/matches/match-2/main-table`] = () => jsonResponse({ match: saved });
        await user.click(checkbox);
        await confirmStep(user, "Set main table");
        expect(await screen.findByText("Main table updated.")).toBeTruthy();
        expect(checkbox.checked).toBe(true);

        await answerRead();
        expect(
          (within(schedule).getByRole("switch", { name: "Main table Worf vs Yar" }) as HTMLInputElement).checked
        ).toBe(true);
      });

      it("shows who disputed a match again after the return, when it was reset and disputed the other way", async () => {
        const { answers } = renderDashboard({
          [SCHEDULE]: () => threeWeeks("dispute"),
          [weekTwoResult]: () => disputedResult("match-2")
        });
        const center = await messageCenter();
        expect(await within(center).findByText("Yar disputed the result Worf entered · Mon, Jun 15")).toBeTruthy();

        // Reset while the tab was away: now Yar entered it and Worf disputed it, a day later. Still match-2.
        const held: Array<() => void> = [];
        answers[weekTwoResult] = () =>
          new Promise<Response>((resolve) =>
            held.push(() =>
              resolve(
                disputedResult("match-2", { disputedAt: "2026-06-17T01:00:00Z", disputer: "user-1", entrant: "user-2" })
              )
            )
          );
        returnToTab();
        await waitFor(() => expect(held.length).toBeGreaterThan(0), RELOAD_WAIT);
        // The line shown stays while the read is out.
        expect(within(center).getByText("Yar disputed the result Worf entered · Mon, Jun 15")).toBeTruthy();

        await act(async () => held.forEach((answer) => answer()));
        expect(
          await within(center).findByText("Worf disputed the result Yar entered · Tue, Jun 16", undefined, RELOAD_WAIT)
        ).toBeTruthy();
        expect(within(center).getByRole("button", { name: "Disputes · 1" })).toBeTruthy();
      });
    });
  });

  it("says a published schedule with no weeks has none (#686)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({ lifecycle_phase: "regular_season", name: "Current Season", status: "active" }),
          current_week_label: "Week 1",
          members: []
        })
      )
      .mockResolvedValueOnce(scheduleEnvelope({ matches: [], rounds: [] }))
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText("No weeks scheduled.")).toBeTruthy();
  });

  it("renders a current-season schedule as a weekly table and edits an upcoming match", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 3",
          members: [
            {
              user: { id: "user-1", username: "commish", display_name: "Commissioner" },
              position: 1,
              match_record: "2-0",
              total_card_pool_count: 52
            },
            {
              user: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              position: 2,
              match_record: "1-1",
              total_card_pool_count: 48
            }
          ]
        })
      )
      .mockResolvedValueOnce(scheduleEnvelope({}, "2099-07-11", "2099-07-18"))
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          match: {
            id: "match-1",
            round_number: 3,
            round_label: "Week 3",
            round_start_date: "2026-07-18",
            status: "scheduled",
            is_bye: false,
            is_main_table: false,
            player_one: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
            player_two: { id: "user-1", username: "commish", display_name: "Commissioner" },
            bye_player: null,
            agreed_match_time_at: null,
            agreed_match_date: null,
            agreed_match_time_set_by_user_id: null
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const standings = await screen.findByLabelText("Current season standings");
    const schedule = await screen.findByLabelText("Current season schedule");
    // The schedule leads the page, with the standings beside it (#722).
    expect(schedule.compareDocumentPosition(standings) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(schedule).getByRole("heading", { name: "Schedule" })).toBeTruthy();
    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    expect(await within(schedule).findByText("No matches this week.")).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText("Week 2")).toBeTruthy();
    expect(within(schedule).getByText("Commissioner vs Ember Mage")).toBeTruthy();

    fireEvent.click(within(schedule).getByRole("button", { name: "Edit match Commissioner vs Ember Mage" }));
    fireEvent.change(within(schedule).getByLabelText("Match week"), { target: { value: "3" } });
    fireEvent.change(within(schedule).getByLabelText("Player one"), { target: { value: "user-2" } });
    fireEvent.change(within(schedule).getByLabelText("Player two"), { target: { value: "user-1" } });
    // Leaving with the match edit unsaved asks first; Stay keeps it (#361).
    fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
    fireEvent.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
    expect((within(schedule).getByLabelText("Match week") as HTMLSelectElement).value).toBe("3");
    // Edit match again would start over from the saved match, so it asks first too; Stay keeps the edits.
    fireEvent.click(within(schedule).getByRole("button", { name: "Edit match Commissioner vs Ember Mage" }));
    fireEvent.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
    expect((within(schedule).getByLabelText("Match week") as HTMLSelectElement).value).toBe("3");
    expect((within(schedule).getByLabelText("Player one") as HTMLSelectElement).value).toBe("user-2");
    fireEvent.click(within(schedule).getByRole("button", { name: "Save match" }));
    expect(within(await findStepDialog("Save match")).getByText("Save match: Week 3, Ember Mage vs Commissioner?")).toBeTruthy();
    await fireConfirmStep("Save match");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/schedule/matches/match-1",
        expect.objectContaining({
          body: JSON.stringify({
            player_one_user_id: "user-2",
            player_two_user_id: "user-1",
            round_number: 3
          }),
          method: "PUT"
        })
      );
    });
    // The message is a toast now, not inline text (#361).
    expect((await screen.findByText("Match updated.")).closest(".psl-toast-notification")).toBeTruthy();
    expect(within(schedule).queryByText("Match updated.")).toBeNull();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText(weekShown("Week 3 of 3"))).toBeTruthy();
    expect(within(schedule).getByText("Week 3")).toBeTruthy();
    expect(within(schedule).getByText("Ember Mage vs Commissioner")).toBeTruthy();
  });

  it.each([
    // 03:59 UTC on 2026-06-06 is still June 5 in New York, so Week 1 hasn't started yet.
    { now: "2026-06-06T03:59:00Z", weeks: ["Week 1", "Week 2", "Week 3"] },
    // New York midnight: Week 1 starts today, so it is left out.
    { now: "2026-06-06T04:00:00Z", weeks: ["Week 2", "Week 3"] }
  ])("offers only weeks that haven't started and shows the refusal when a week starts first ($now, #588)", async ({ now, weeks }) => {
    // Only Date is faked, so Testing Library's polling keeps running.
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    const message = "You can only move a match to a week that hasn't started.";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 1",
          members: []
        })
      )
      // Week 1 starts on 2026-06-06; weeks 2 and 3 are far ahead.
      .mockResolvedValueOnce(scheduleEnvelope({}, "2099-07-11", "2099-07-18"))
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(jsonResponse({ error: { code: "target_week_started", message } }, { status: 422 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    await within(schedule).findByText(weekShown("Week 1 of 3"));
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    fireEvent.click(within(schedule).getByRole("button", { name: "Edit match Commissioner vs Ember Mage" }));
    const weekOptions = within(within(schedule).getByLabelText("Match week")).getAllByRole("option");
    expect(weekOptions.map((option) => option.textContent)).toEqual(weeks);

    fireEvent.change(within(schedule).getByLabelText("Match week"), { target: { value: "3" } });
    fireEvent.click(within(schedule).getByRole("button", { name: "Save match" }));
    await fireConfirmStep("Save match");

    expect(await within(await findStepDialog("Save match")).findByText(message)).toBeTruthy();
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/season-1/schedule/matches/match-1",
      expect.objectContaining({ method: "PUT" })
    );
    expect(screen.queryByText("Match updated.")).toBeNull();
  });

  it.each([
    { canEdit: true, now: "2099-07-11T03:59:00Z", offsetSeconds: 0 },
    { canEdit: false, now: "2099-07-11T04:00:00Z", offsetSeconds: 0 },
    // The sandbox clock runs an hour ahead, so New York midnight has already passed.
    { canEdit: false, now: "2099-07-11T03:00:00Z", offsetSeconds: 3600 }
  ])("locks a round's match editor at New York midnight ($now, sandbox offset $offsetSeconds s)", async ({ canEdit, now, offsetSeconds }) => {
    // Only Date is faked, so Testing Library's polling keeps running.
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    window.localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, String(offsetSeconds));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 3",
          members: []
        })
      )
      .mockResolvedValueOnce(scheduleEnvelope({}, "2099-07-11", "2099-07-18"))
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    // The schedule opens on the week that runs (#723): Week 2 from midnight on.
    await within(schedule).findByText(weekShown(canEdit ? "Week 1 of 3" : "Week 2 of 3"));
    if (canEdit) {
      fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    }
    expect(within(schedule).getByText("Commissioner vs Ember Mage")).toBeTruthy();

    expect(
      within(schedule).queryByRole("button", { name: "Edit match Commissioner vs Ember Mage" }) !== null
    ).toBe(canEdit);
  });

  function catchUpDashboardFetch(...responses: Response[]) {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        verifiedUserResponse(["season_settings.write", "schedule.write", "season_lifecycle.write"])
      )
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 2,
            catch_up: true,
            catch_up_finished_at: null,
            in_catch_up: true,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 3",
          members: []
        })
      )
      // Every round has started: the season was published after its start date.
      .mockResolvedValueOnce(scheduleEnvelope({}, "2020-07-11", "2020-07-18"))
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
    for (const response of responses) {
      fetchMock.mockResolvedValueOnce(response);
    }
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  const catchUpBanner =
    "This season is in catch-up. Enter past weeks, results and Weekly Adds, then finish catch-up.";

  it("edits a past round's match in catch-up and finishes catch-up after listing what is missing", async () => {
    const finishedSeason = seasonDetail({
      active_participant_count: 2,
      catch_up: true,
      catch_up_finished_at: "2026-12-02T15:00:00Z",
      in_catch_up: false,
      lifecycle_phase: "regular_season",
      name: "Current Season",
      status: "active"
    });
    const fetchMock = catchUpDashboardFetch(
      jsonResponse({
        missing_results: [
          { match_id: "match-1", round_number: 2, player_one_name: "Commissioner", player_two_name: "Ember Mage" }
        ],
        missing_weekly_adds: [{ user_id: "user-2", display_name: "Ember Mage", week_numbers: [1, 3] }]
      }),
      jsonResponse({ error: { code: "catch_up_conflict", message: "Catch-up changed; try again." } }, { status: 409 }),
      jsonResponse({ season: finishedSeason }),
      // The dashboard asked for again, since the focus can move to another season (#724).
      commissionerDashboardResponse({ focus: "current", season: finishedSeason, current_week_label: "Week 3", members: [] })
    );

    renderAt("/commissioner");

    expect(await screen.findByText(catchUpBanner)).toBeTruthy();
    const schedule = await screen.findByLabelText("Current season schedule");
    await within(schedule).findByText(weekShown("Week 3 of 3"));
    fireEvent.click(within(schedule).getByRole("button", { name: "Previous week" }));
    fireEvent.click(within(schedule).getByRole("button", { name: "Edit match Commissioner vs Ember Mage" }));
    const weekOptions = within(within(schedule).getByLabelText("Match week")).getAllByRole("option");
    expect(weekOptions.map((option) => option.textContent)).toEqual(["Week 1", "Week 2", "Week 3"]);
    fireEvent.click(within(schedule).getByRole("button", { name: "Cancel edit" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });

    fireEvent.click(screen.getByRole("button", { name: "Finish catch-up" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish catch-up" });
    expect(fetchMock).toHaveBeenNthCalledWith(6, "/api/v1/seasons/season-1/catch-up", expect.anything());
    // Regular-season periods are Weeks (#686).
    expect(within(dialog).getByText(/started weeks can't be edited and past weeks close again/)).toBeTruthy();
    expect(await within(dialog).findByText("Week 2: Commissioner vs Ember Mage")).toBeTruthy();
    // Stored week 1 is Pre-Week 1 and stored week 3 is Week 2 (#451).
    expect(within(dialog).getByText("Ember Mage: Pre-Week 1, Week 2")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Finish catch-up" }).className).toContain("is-danger");
    fireEvent.click(within(dialog).getByRole("button", { name: "Finish catch-up" }));
    // A failure stays in the dialog with the error, so the commissioner can retry (#361).
    expect(await within(dialog).findByText("Catch-up changed; try again.")).toBeTruthy();
    // The check is loaded, so Finish is the retry (#729).
    expect(within(dialog).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(dialog);
    expect(screen.getByRole("dialog", { name: "Finish catch-up" })).toBe(dialog);
    expect(screen.queryByText("Catch-up finished.")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Finish catch-up" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        8,
        "/api/v1/seasons/season-1/catch-up/finish",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(await screen.findByText("Catch-up finished.")).toBeTruthy();
    expect(screen.queryByText(catchUpBanner)).toBeNull();
    expect(screen.queryByRole("button", { name: "Finish catch-up" })).toBeNull();
    // Finished: the past round is locked again.
    expect(within(schedule).queryByRole("button", { name: "Edit match Commissioner vs Ember Mage" })).toBeNull();
  });

  it("says nothing is missing when every past match and Weekly Add is in", async () => {
    const fetchMock = catchUpDashboardFetch(jsonResponse({ missing_results: [], missing_weekly_adds: [] }));

    renderAt("/commissioner");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
    fireEvent.click(screen.getByRole("button", { name: "Finish catch-up" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish catch-up" });
    expect(
      await within(dialog).findByText(
        "Every past match has a result and every player has a Weekly Add for each past week."
      )
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep catch-up" }));
    expect(screen.queryByRole("dialog", { name: "Finish catch-up" })).toBeNull();
    expect(screen.getByText(catchUpBanner)).toBeTruthy();
  });

  it("keeps Finish catch-up off until its check loads, with Try again after a failed check (#729)", async () => {
    const failedCheck = () =>
      jsonResponse({ error: { code: "internal_error", message: "Something went wrong." } }, { status: 500 });
    const goodCheck = deferredResponse();
    const fetchMock = catchUpDashboardFetch(failedCheck(), failedCheck());
    fetchMock.mockReturnValueOnce(goodCheck.promise);
    const user = userEvent.setup();

    renderAt("/commissioner");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
    await user.click(screen.getByRole("button", { name: "Finish catch-up" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish catch-up" });
    const finish = within(dialog).getByRole("button", { name: "Finish catch-up" }) as HTMLButtonElement;
    const checkError = "What catch-up is missing couldn't be loaded.";
    expect((await within(dialog).findByRole("alert")).textContent).toContain(checkError);
    expect(finish.disabled).toBe(true);
    fireEvent.click(finish);

    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(checkError);
    expect(fetchMock).toHaveBeenCalledTimes(7);
    expect(finish.disabled).toBe(true);

    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(within(dialog).getByText("Checking what is missing…")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(finish.disabled).toBe(true);
    // Try again is gone; the focus stays in the dialog, so Escape and Tab keep working.
    expect(document.activeElement).toBe(dialog);
    await answerLate(
      goodCheck.answer,
      jsonResponse({
        missing_results: [
          { match_id: "match-1", round_number: 2, player_one_name: "Commissioner", player_two_name: "Ember Mage" }
        ],
        missing_weekly_adds: []
      })
    );
    expect(within(dialog).getByText("Week 2: Commissioner vs Ember Mage")).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(finish.disabled).toBe(false);
    expect(document.activeElement).toBe(dialog);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    // Only checks went out, never a finish.
    expect(fetchMock.mock.calls.slice(5).map(([url]) => url)).toEqual(
      Array(3).fill("/api/v1/seasons/season-1/catch-up")
    );
  });

  it("treats a catch-up check without its lists as failed, not as nothing missing (#729)", async () => {
    const fetchMock = catchUpDashboardFetch(
      jsonResponse({}),
      jsonResponse({ missing_results: [], missing_weekly_adds: [] })
    );
    const user = userEvent.setup();
    const nothingMissing = "Every past match has a result and every player has a Weekly Add for each past week.";

    renderAt("/commissioner");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
    await user.click(screen.getByRole("button", { name: "Finish catch-up" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish catch-up" });
    const finish = within(dialog).getByRole("button", { name: "Finish catch-up" }) as HTMLButtonElement;
    expect((await within(dialog).findByRole("alert")).textContent).toContain("What catch-up is missing couldn't be loaded.");
    expect(within(dialog).queryByText(nothingMissing)).toBeNull();
    expect(finish.disabled).toBe(true);
    fireEvent.click(finish);

    await user.click(within(dialog).getByRole("button", { name: "Try again" }));
    expect(await within(dialog).findByText(nothingMissing)).toBeTruthy();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(finish.disabled).toBe(false);
    // Only checks went out, never a finish.
    expect(fetchMock.mock.calls.slice(5).map(([url]) => url)).toEqual(
      Array(2).fill("/api/v1/seasons/season-1/catch-up")
    );
  });

  it("keeps a scheduled player the member list hides available in the match editor", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            include_commissioner_as_member: false,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 3",
          members: [
            {
              user: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              position: 1,
              match_record: "1-1",
              total_card_pool_count: 48
            }
          ]
        })
      )
      .mockResolvedValueOnce(scheduleEnvelope({}, "2099-07-11", "2099-07-18"))
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    fireEvent.click(within(schedule).getByRole("button", { name: "Edit match Commissioner vs Ember Mage" }));

    const playerOne = within(schedule).getByLabelText("Player one") as HTMLSelectElement;
    const playerTwo = within(schedule).getByLabelText("Player two") as HTMLSelectElement;
    expect(playerOne.value).toBe("user-1");
    expect(Array.from(playerTwo.options, (option) => option.textContent)).toEqual(["Ember Mage", "Commissioner"]);
  });

  it("keeps hidden roster player selectable after last fixture is repaired", async () => {
    // commish is on the schedule's roster, hidden from the member list, and has no fixture left.
    const embermage = { id: "user-2", username: "embermage", display_name: "Ember Mage" };
    const stormcaller = { id: "user-3", username: "stormcaller", display_name: "Storm Caller" };
    const match = {
      id: "match-1",
      round_number: 2,
      round_label: "Week 2",
      round_start_date: "2099-07-11",
      status: "scheduled",
      is_bye: false,
      is_main_table: false,
      player_one: embermage,
      player_two: stormcaller,
      bye_player: null,
      agreed_match_time_at: null,
      agreed_match_date: null,
      agreed_match_time_set_by_user_id: null
    };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            include_commissioner_as_member: false,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 3",
          members: [embermage, stormcaller].map((user, index) => ({
            user,
            position: index + 1,
            match_record: "0-0",
            total_card_pool_count: 40
          }))
        })
      )
      .mockResolvedValueOnce(
        scheduleEnvelope(
          {
            matches: [match],
            participants: [{ id: "user-1", username: "commish", display_name: "Commissioner" }, embermage, stormcaller]
          },
          "2099-07-11",
          "2099-07-18"
        )
      )
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          match: {
            ...match,
            player_one: { id: "user-1", username: "commish", display_name: "Commissioner" }
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText("Missing this week: Commissioner · No one double-booked")).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Edit match Ember Mage vs Storm Caller" }));

    const playerOne = within(schedule).getByLabelText("Player one") as HTMLSelectElement;
    const playerTwo = within(schedule).getByLabelText("Player two") as HTMLSelectElement;
    expect(Array.from(playerOne.options, (option) => option.value)).toContain("user-1");
    expect(Array.from(playerTwo.options, (option) => option.value)).toContain("user-1");
    fireEvent.change(playerOne, { target: { value: "user-1" } });
    fireEvent.click(within(schedule).getByRole("button", { name: "Save match" }));
    await fireConfirmStep("Save match");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/schedule/matches/match-1",
        expect.objectContaining({
          body: JSON.stringify({
            player_one_user_id: "user-1",
            player_two_user_id: "user-3",
            round_number: 2
          }),
          method: "PUT"
        })
      );
    });
  });

  // After commissioner edits: commish plays twice in week 1 and not at all in week 2, duskblade has
  // no fixture left, and week 3 has a bye. commish is on the roster but hidden from the member list;
  // newcomer is a member who isn't on the schedule's roster.
  async function renderEditedScheduleWeeks() {
    const commish = { id: "user-1", username: "commish", display_name: "Commissioner" };
    const embermage = { id: "user-2", username: "embermage", display_name: "Ember Mage" };
    const stormcaller = { id: "user-3", username: "stormcaller", display_name: "Storm Caller" };
    // No display name, so every page shows the username.
    const duskblade = { id: "user-4", username: "duskblade", display_name: null };
    const newcomer = { id: "user-5", username: "newcomer", display_name: "Newcomer" };
    type Player = typeof commish;
    const weekMatch = (
      id: string,
      roundNumber: number,
      playerOne: Player | null,
      playerTwo: Player | null,
      byePlayer: Player | null = null
    ) => ({
      id,
      round_number: roundNumber,
      round_label: `Week ${roundNumber}`,
      round_start_date: "2099-07-11",
      status: "scheduled",
      is_bye: byePlayer !== null,
      is_main_table: false,
      player_one: playerOne,
      player_two: playerTwo,
      bye_player: byePlayer,
      agreed_match_time_at: null,
      agreed_match_date: null,
      agreed_match_time_set_by_user_id: null
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 5,
            include_commissioner_as_member: false,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 1",
          members: [embermage, stormcaller, duskblade, newcomer].map((user, index) => ({
            user,
            position: index + 1,
            match_record: "0-0",
            total_card_pool_count: 40
          }))
        })
      )
      .mockResolvedValueOnce(
        scheduleEnvelope(
          {
            matches: [
              weekMatch("match-1", 1, commish, embermage),
              weekMatch("match-2", 1, commish, stormcaller),
              weekMatch("match-3", 2, embermage, stormcaller),
              weekMatch("match-4", 3, commish, stormcaller),
              weekMatch("bye-1", 3, null, null, embermage)
            ],
            participants: [commish, embermage, stormcaller, duskblade]
          },
          "2099-07-11",
          "2099-07-18"
        )
      )
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    return schedule;
  }

  it("labels a player with two matches in one week as double-booked", async () => {
    const schedule = await renderEditedScheduleWeeks();

    expect(within(schedule).getAllByText("Commissioner double-booked")).toHaveLength(2);
    expect(within(schedule).getByText("Missing this week: duskblade · Double-booked: Commissioner")).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText(weekShown("Week 2 of 3"))).toBeTruthy();
    expect(within(schedule).queryByText("Commissioner double-booked")).toBeNull();
  });

  it("notes a roster player re-paired out of every fixture as missing each week", async () => {
    const schedule = await renderEditedScheduleWeeks();

    expect(within(schedule).getByText("Missing this week: duskblade · Double-booked: Commissioner")).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText(weekShown("Week 3 of 3"))).toBeTruthy();
    // embermage has the bye, so only duskblade is missing.
    expect(within(schedule).getByText("Missing this week: duskblade · No one double-booked")).toBeTruthy();
  });

  it("words a bye as the player having a bye, with Bye as its closeout", async () => {
    const schedule = await renderEditedScheduleWeeks();

    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    const byeRow = within(schedule).getByRole("rowheader", { name: "Ember Mage has a bye" }).closest("tr");
    expect(byeRow).not.toBeNull();
    expect(within(byeRow as HTMLElement).getByText("Bye").className).toContain("psl-season-status");
    expect(within(byeRow as HTMLElement).queryByRole("button")).toBeNull();
  });

  it("notes a roster player hidden from the member list as missing", async () => {
    const schedule = await renderEditedScheduleWeeks();

    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText(weekShown("Week 2 of 3"))).toBeTruthy();
    expect(within(schedule).getByText("Missing this week: Commissioner, duskblade · No one double-booked")).toBeTruthy();
  });

  // null draftBlockers means the season has no draft at all.
  function unpublishedScheduleFetchMock(
    draftBlockers: string[] | null,
    generateResponse?: () => Response,
    // Returns nothing to let that publish go through.
    publishResponse?: () => Response | undefined
  ) {
    let hasFreshDraft = false;
    let isPublished = false;
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write", "schedule.write"]);
      }
      if (url.includes("/commissioner/dashboard")) {
        // Like the real endpoint, loading the dashboard never publishes (#586).
        return commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: isPublished ? "Week 1" : null,
          members: []
        });
      }
      if (url.includes("/schedule/draft/validation")) {
        if (draftBlockers === null) {
          return jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 });
        }
        return jsonResponse({
          validation: {
            is_valid: draftBlockers.length === 0,
            blockers: draftBlockers,
            expected_rounds: 3,
            expected_pairings: 6
          }
        });
      }
      if (url.includes("/schedule/draft/generate") && init?.method === "POST") {
        if (generateResponse) {
          return generateResponse();
        }
        hasFreshDraft = true;
        return scheduleEnvelope({}, "2099-07-11", "2099-07-18");
      }
      if (url.includes("/schedule/publish") && init?.method === "POST") {
        const refusal = publishResponse?.();
        if (refusal) {
          return refusal;
        }
        // Publishes the draft, whether just generated or already saved.
        isPublished = hasFreshDraft || draftBlockers !== null;
        return scheduleEnvelope({}, "2099-07-11", "2099-07-18");
      }
      if (url.includes("/schedule?view=published")) {
        return isPublished
          ? scheduleEnvelope({}, "2099-07-11", "2099-07-18")
          : jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 });
      }
      if (url.includes("/standings")) {
        return standingsResponse();
      }
      return jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 });
    });
  }

  // The POSTs in order: generating makes a draft, and only the publish route makes it live (#586).
  function postedUrls(fetchMock: ReturnType<typeof unpublishedScheduleFetchMock>): string[] {
    return fetchMock.mock.calls.filter(([, init]) => init?.method === "POST").map(([input]) => String(input));
  }

  const generateThenPublish = [
    "/api/v1/seasons/season-1/schedule/draft/generate",
    "/api/v1/seasons/season-1/schedule/publish"
  ];

  // Once a publish has gone through, the dashboard refresh fails.
  function failDashboardAfterPublish(baseFetch: ReturnType<typeof unpublishedScheduleFetchMock>) {
    let hasPublished = false;
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      hasPublished = hasPublished || (url.includes("/schedule/publish") && init?.method === "POST");
      if (hasPublished && url.includes("/commissioner/dashboard")) {
        return jsonResponse({ error: { code: "internal_error", message: "Something went wrong." } }, { status: 500 });
      }
      return baseFetch(input, init);
    });
  }

  it("offers to regenerate the schedule when the player list changed after the draft", async () => {
    const fetchMock = unpublishedScheduleFetchMock(["schedule_membership_changed"]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    const regenerate = await within(schedule).findByRole("button", { name: "Regenerate schedule" });
    expect(within(schedule).getByText(/player list changed/i)).toBeTruthy();
    expect(within(schedule).queryByRole("alert")).toBeNull();

    fireEvent.click(regenerate);
    const step = await findStepDialog("Regenerate schedule");
    expect(
      within(step).getByText(
        "Regenerate and publish the schedule? This replaces the current draft schedule. Pending invites are cancelled and no one else can join."
      )
    ).toBeTruthy();
    expect(within(step).getByRole("button", { name: "Regenerate schedule" }).className).toContain("is-danger");
    await fireConfirmStep("Regenerate schedule");

    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    expect(within(schedule).queryByRole("button", { name: "Regenerate schedule" })).toBeNull();
    expect(postedUrls(fetchMock)).toEqual(generateThenPublish);
  });

  it.each([
    [["schedule_exceeds_regular_season"], /last week starts after the regular season ends/i],
    // The player-list problem comes first: regenerating fixes it and rechecks the season length.
    [["schedule_exceeds_regular_season", "schedule_membership_changed"], /player list changed/i]
  ])("explains why a draft with blockers %j isn't published", async (blockers, message) => {
    globalThis.fetch = unpublishedScheduleFetchMock(blockers) as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(message)).toBeTruthy();
    expect(within(schedule).getByRole("button", { name: "Regenerate schedule" })).toBeTruthy();
    expect(within(schedule).queryByRole("alert")).toBeNull();
  });

  it("offers to publish a draft that matches the player list, and publishes it only on confirm", async () => {
    const fetchMock = unpublishedScheduleFetchMock([]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    const publish = await within(schedule).findByRole("button", { name: "Publish schedule" });
    expect(within(schedule).queryByRole("alert")).toBeNull();
    expect(within(schedule).queryByRole("button", { name: "Regenerate schedule" })).toBeNull();
    expect(within(schedule).queryByRole("button", { name: "Generate schedule" })).toBeNull();
    // Loading the page changed nothing (#586).
    expect(postedUrls(fetchMock)).toEqual([]);

    fireEvent.click(publish);
    fireEvent.click(within(await findStepDialog("Publish schedule")).getByRole("button", { name: "Cancel" }));
    expect(postedUrls(fetchMock)).toEqual([]);
    fireEvent.click(publish);
    expect(
      within(await findStepDialog("Publish schedule")).getByText(
        "Publish the schedule? Pending invites are cancelled and no one else can join."
      )
    ).toBeTruthy();
    await fireConfirmStep("Publish schedule");

    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    expect(within(schedule).queryByRole("button", { name: "Publish schedule" })).toBeNull();
    expect(postedUrls(fetchMock)).toEqual(["/api/v1/seasons/season-1/schedule/publish"]);
  });

  it("keeps the publish step open with the server's reason when publishing is refused (#538)", async () => {
    const reason = "The schedule's last week starts after the regular season ends.";
    globalThis.fetch = unpublishedScheduleFetchMock([], undefined, () =>
      jsonResponse({ error: { code: "schedule_publish_blocked", message: reason } }, { status: 422 })
    ) as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    fireEvent.click(await within(schedule).findByRole("button", { name: "Publish schedule" }));
    await fireConfirmStep("Publish schedule");

    expect((await within(await findStepDialog("Publish schedule")).findByRole("alert")).textContent).toContain(reason);
    expect(within(schedule).queryByText(weekShown("Week 1 of 3"))).toBeNull();
  });

  it.each([
    ["Publish schedule", [], ["/api/v1/seasons/season-1/schedule/publish"], "Schedule published."],
    ["Generate schedule", null, generateThenPublish, "Schedule generated."]
  ])(
    "ends %s as a success when only the dashboard refresh after publishing fails",
    async (button: string, blockers: string[] | null, posts: string[], success: string) => {
      const fetchMock = failDashboardAfterPublish(unpublishedScheduleFetchMock(blockers));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      renderAt("/commissioner");

      const schedule = await screen.findByLabelText("Current season schedule");
      fireEvent.click(await within(schedule).findByRole("button", { name: button }));
      await fireConfirmStep(button);

      // The publish went through, so the step closes with a warning instead of offering a retry.
      expect(await screen.findByText(`${success} Reload the page to see the latest dashboard.`)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
      expect(postedUrls(fetchMock)).toEqual(posts);
    }
  );

  it("generates and publishes the first schedule when the season has no draft", async () => {
    const fetchMock = unpublishedScheduleFetchMock(null);
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    const generate = await within(schedule).findByRole("button", { name: "Generate schedule" });
    expect(within(schedule).getByText(/no schedule yet/i)).toBeTruthy();
    expect(within(schedule).queryByRole("alert")).toBeNull();
    expect(within(schedule).queryByRole("button", { name: "Regenerate schedule" })).toBeNull();

    fireEvent.click(generate);
    fireEvent.click(within(await findStepDialog("Generate schedule")).getByRole("button", { name: "Cancel" }));
    expect(postedUrls(fetchMock)).toEqual([]);
    fireEvent.click(generate);
    const step = await findStepDialog("Generate schedule");
    expect(
      within(step).getByText("Generate and publish the schedule? Pending invites are cancelled and no one else can join.")
    ).toBeTruthy();
    // It replaces nothing, so it isn't marked as a risky step (#729).
    expect(within(step).getByRole("button", { name: "Generate schedule" }).className).not.toContain("is-danger");
    await fireConfirmStep("Generate schedule");
    expect(generate.hasAttribute("disabled")).toBe(true);

    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    expect(within(schedule).queryByRole("button", { name: "Generate schedule" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/schedule/draft/generate",
      expect.objectContaining({ body: JSON.stringify({ replace_existing: false }), method: "POST" })
    );
    expect(postedUrls(fetchMock)).toEqual(generateThenPublish);
  });

  it("keeps the generate step open with the server's reason when publishing is refused (#538)", async () => {
    const reason = "The schedule's last week starts after the regular season ends.";
    const baseFetch = unpublishedScheduleFetchMock(null, undefined, () =>
      jsonResponse({ error: { code: "schedule_publish_blocked", message: reason } }, { status: 422 })
    );
    let hasDraft = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      hasDraft = hasDraft || url.includes("/schedule/draft/generate");
      // The refused draft stays a draft that runs past the regular season.
      if (hasDraft && url.includes("/schedule/draft/validation")) {
        return jsonResponse({
          validation: { is_valid: false, blockers: ["schedule_exceeds_regular_season"], expected_rounds: 3, expected_pairings: 6 }
        });
      }
      return baseFetch(input, init);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    fireEvent.click(await within(schedule).findByRole("button", { name: "Generate schedule" }));
    await fireConfirmStep("Generate schedule");

    expect((await within(await findStepDialog("Generate schedule")).findByRole("alert")).textContent).toContain(reason);
    // The card rechecks the new draft, so it offers Regenerate rather than a Generate the server would refuse.
    expect(await within(schedule).findByRole("button", { name: "Regenerate schedule" })).toBeTruthy();
    expect(within(schedule).queryByText(weekShown("Week 1 of 3"))).toBeNull();
    expect(postedUrls(fetchMock)).toEqual(generateThenPublish);
  });

  it("retries only the publish after Generate's publish was refused", async () => {
    const refusals = [
      jsonResponse({ error: { code: "schedule_publish_blocked", message: "Publishing failed. Try again." } }, { status: 422 })
    ];
    const fetchMock = unpublishedScheduleFetchMock(null, undefined, () => refusals.shift());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    fireEvent.click(await within(schedule).findByRole("button", { name: "Generate schedule" }));
    await fireConfirmStep("Generate schedule");
    expect(await within(await findStepDialog("Generate schedule")).findByText("Publishing failed. Try again.")).toBeTruthy();
    await fireConfirmStep("Generate schedule");

    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    // The draft from the first try is kept: one generate, two publishes.
    expect(postedUrls(fetchMock)).toEqual([...generateThenPublish, "/api/v1/seasons/season-1/schedule/publish"]);
  });

  it("shows the error and keeps Generate schedule when generating the first schedule fails", async () => {
    globalThis.fetch = unpublishedScheduleFetchMock(null, () =>
      jsonResponse(
        { error: { code: "schedule_draft_exists", message: "A draft schedule already exists." } },
        { status: 409 }
      )
    ) as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    fireEvent.click(await within(schedule).findByRole("button", { name: "Generate schedule" }));
    await fireConfirmStep("Generate schedule");

    // A refused generate keeps the confirm step open with the reason (#361).
    expect((await within(await findStepDialog("Generate schedule")).findByRole("alert")).textContent).toContain("A draft schedule already exists.");
    expect(within(schedule).getByRole("button", { name: "Generate schedule" }).hasAttribute("disabled")).toBe(false);
  });

  // The same answers for a user with these grants.
  function signedInWith(
    permissions: string[],
    baseFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
  ) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/auth/me") ? verifiedUserResponse(permissions) : baseFetch(input, init)
    );
  }

  function askedDraftValidation(fetchMock: ReturnType<typeof signedInWith>): boolean {
    return fetchMock.mock.calls.some(([input]) => String(input).includes("/schedule/draft/validation"));
  }

  // The server refuses the draft's validation and all three actions without Schedule write, so the dashboard asks for
  // none of them, and says only that nothing is published: it can't tell whether there is a draft (#728).
  it.each([[null], [[]], [["schedule_membership_changed"]]])(
    "shows a commissioner without Schedule write no draft actions for draft blockers %j",
    async (blockers) => {
      const fetchMock = signedInWith(["season_settings.write"], unpublishedScheduleFetchMock(blockers));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      renderAt("/commissioner");

      const schedule = await screen.findByLabelText("Current season schedule");
      expect(await within(schedule).findByText("No schedule has been published yet.")).toBeTruthy();
      expect(within(schedule).queryByText("This season has no schedule yet.")).toBeNull();
      for (const button of ["Generate schedule", "Publish schedule", "Regenerate schedule"]) {
        expect(within(schedule).queryByRole("button", { name: button })).toBeNull();
      }
      expect(within(schedule).queryByRole("alert")).toBeNull();
      expect(askedDraftValidation(fetchMock)).toBe(false);
    }
  );

  it("validates the draft for a commissioner with Schedule write", async () => {
    const fetchMock = signedInWith(["season_settings.write", "schedule.write"], unpublishedScheduleFetchMock([]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByRole("button", { name: "Publish schedule" })).toBeTruthy();
    expect(askedDraftValidation(fetchMock)).toBe(true);
  });

  // Both call Schedule write endpoints, so they show only with it (#728).
  it.each([
    [["season_settings.write"], false],
    [["season_settings.write", "schedule.write"], true]
  ])("with grants %j, shows the published schedule's main table toggle and Edit match: %s", async (permissions, isShown) => {
    const unpublished = unpublishedScheduleFetchMock(null);
    // Published from the start, with editable weeks.
    globalThis.fetch = signedInWith(permissions, async (input, init) =>
      String(input).includes("/schedule?view=published")
        ? scheduleEnvelope({}, "2099-07-11", "2099-07-18")
        : unpublished(input, init)
    ) as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(schedule).getByRole("button", { name: "Open match Commissioner vs Ember Mage" })).toBeTruthy();
    expect(within(schedule).queryByRole("switch", { name: "Main table Commissioner vs Ember Mage" }) !== null).toBe(
      isShown
    );
    expect(within(schedule).queryByRole("button", { name: "Edit match Commissioner vs Ember Mage" }) !== null).toBe(
      isShown
    );
  });

  // Without the toggle, the column still says which match is the main table (#728).
  it("shows a commissioner without Schedule write the main table match as text, with no toggle", async () => {
    const weekTwoMatch = (id: string, players: [string, string, string][], isMainTable: boolean) => ({
      id,
      round_number: 2,
      round_label: "Week 2",
      round_start_date: "2099-07-11",
      status: "scheduled",
      is_bye: false,
      is_main_table: isMainTable,
      player_one: { id: players[0][0], username: players[0][1], display_name: players[0][2] },
      player_two: { id: players[1][0], username: players[1][1], display_name: players[1][2] },
      bye_player: null,
      agreed_match_time_at: null,
      agreed_match_date: null,
      agreed_match_time_set_by_user_id: null
    });
    const unpublished = unpublishedScheduleFetchMock(null);
    globalThis.fetch = signedInWith(["season_settings.write"], async (input, init) =>
      String(input).includes("/schedule?view=published")
        ? scheduleEnvelope(
            {
              matches: [
                weekTwoMatch("match-1", [["user-1", "commish", "Commissioner"], ["user-2", "embermage", "Ember Mage"]], true),
                weekTwoMatch("match-2", [["user-3", "sentmage", "Sent Mage"], ["user-4", "rootbinder", "Root Binder"]], false)
              ]
            },
            "2099-07-11",
            "2099-07-18"
          )
        : unpublished(input, init)
    ) as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    const row = (name: string) => within(schedule).getByRole("rowheader", { name }).closest("tr") as HTMLElement;
    expect(within(row("Commissioner vs Ember Mage")).getByText("Main table")).toBeTruthy();
    expect(within(row("Sent Mage vs Root Binder")).queryByText("Main table")).toBeNull();
    expect(within(schedule).queryAllByRole("checkbox")).toHaveLength(0);
  });

  // A current season in week one: the backend's can_invite_users answers whether invites are still open.
  function weekOneDashboardFetchMock({
    canInviteUsers = true,
    hasPublishedSchedule = false,
    participants
  }: {
    canInviteUsers?: boolean;
    hasPublishedSchedule?: boolean;
    participants?: () => Promise<Response>;
  } = {}) {
    let isPublished = hasPublishedSchedule;
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        // Schedule write for the tests that generate the schedule (#728).
        return verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]);
      }
      if (url.includes("/commissioner/dashboard")) {
        return commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: isPublished ? "Week 1" : null,
          members: []
        });
      }
      if (url.includes("/schedule?view=published")) {
        return isPublished
          ? scheduleEnvelope()
          : jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 });
      }
      if (url.includes("/schedule/draft/validation")) {
        return jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 });
      }
      if (url.includes("/schedule/draft/generate") && init?.method === "POST") {
        return scheduleEnvelope();
      }
      if (url.includes("/schedule/publish") && init?.method === "POST") {
        isPublished = true;
        return scheduleEnvelope();
      }
      if (url.includes("/participants")) {
        return participants ? participants() : participantsResponse(canInviteUsers);
      }
      if (url.includes("/invites/search")) {
        return inviteSearchResponse();
      }
      if (url === "/api/v1/seasons/season-1/invites" && init?.method === "POST") {
        return jsonResponse({
          invite: {
            id: "invite-1",
            season_id: "season-1",
            invitee: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
            invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
            status: "pending",
            expires_at: "2026-07-01T12:00:00Z",
            sent_at: "2026-06-25T12:00:00Z",
            resent_at: null,
            accepted_at: null,
            declined_at: null,
            canceled_at: null,
            available_actions: []
          }
        }, { status: 201 });
      }
      if (url.includes("/standings")) {
        return standingsResponse();
      }
      return jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 });
    });
  }

  it("searches and invites members from the Dashboard while week-one invites are open", async () => {
    const fetchMock = weekOneDashboardFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const invites = await screen.findByLabelText("Members");
    expect(await within(invites).findByText("embermage")).toBeTruthy();

    fireEvent.change(within(invites).getByLabelText("Search members"), { target: { value: "ember" } });
    fireEvent.click(within(invites).getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/invites/search?q=ember&limit=100&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });

    fireEvent.click(await within(invites).findByRole("button", { name: "Invite embermage" }));
    await fireConfirmStep("Send invite");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/invites",
        expect.objectContaining({
          body: JSON.stringify({ invitee_user_id: "user-2" }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("Invite sent to embermage.")).toBeTruthy();
  });

  // The retired /details page listed pending invites with their expiry (#521).
  it("shows when each pending invite expires, as a time with its zone", async () => {
    const roster = (await participantsResponse().json()) as Record<string, unknown>;
    const fetchMock = weekOneDashboardFetchMock({
      participants: async () =>
        jsonResponse({
          ...roster,
          pending_invites: [
            {
              id: "invite-sent",
              season_id: "season-1",
              invitee: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
              invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
              status: "pending",
              expires_at: "2026-06-02T12:00:00Z",
              sent_at: "2026-05-26T12:00:00Z",
              resent_at: null,
              accepted_at: null,
              declined_at: null,
              canceled_at: null,
              available_actions: []
            }
          ]
        })
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const invites = await screen.findByLabelText("Members");
    const candidateRow = (name: string) =>
      within(invites).getByText(name).closest("li") as HTMLElement;
    expect(await within(invites).findByText("sentmage")).toBeTruthy();
    expect(within(candidateRow("sentmage")).getByText("Expires Tue, Jun 2, 8:00 AM EDT")).toBeTruthy();
    expect(within(candidateRow("embermage")).queryByText(/^Expires/)).toBeNull();

    fireEvent.click(within(invites).getByRole("button", { name: "Invite embermage" }));
    await fireConfirmStep("Send invite");

    expect(await within(candidateRow("embermage")).findByText("Expires Wed, Jul 1, 8:00 AM EDT")).toBeTruthy();
  });

  it("hides the Dashboard member invite search after the week-one cutoff", async () => {
    const fetchMock = weekOneDashboardFetchMock({ canInviteUsers: false });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByRole("heading", { name: "Current Season" })).toBeTruthy();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/participants?limit=50&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.queryByLabelText("Members")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/invites/search"), expect.anything());
  });

  it("skips invite capabilities and hides the Dashboard member invite search once the schedule is published", async () => {
    const fetchMock = weekOneDashboardFetchMock({ hasPublishedSchedule: true });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(weekShown(/Week \d of 3/))).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(screen.queryByLabelText("Members")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/participants"), expect.anything());
  });

  const weekOneParticipantsUrl = "/api/v1/seasons/season-1/participants?limit=50&offset=0";

  async function settleRequests() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function expectNoDashboardInviteSearch(fetchMock: ReturnType<typeof weekOneDashboardFetchMock>) {
    expect(screen.queryByLabelText("Members")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/invites/search"), expect.anything());
  }

  it("keeps the Dashboard member invite search hidden while invite capabilities load", async () => {
    const fetchMock = weekOneDashboardFetchMock({ participants: () => new Promise<Response>(() => undefined) });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(weekOneParticipantsUrl, expect.objectContaining({ credentials: "include" }));
    });
    await settleRequests();

    expectNoDashboardInviteSearch(fetchMock);
  });

  it("keeps the Dashboard member invite search hidden when invite capabilities fail to load", async () => {
    const fetchMock = weekOneDashboardFetchMock({
      participants: () => Promise.reject(new TypeError("Failed to fetch"))
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(weekOneParticipantsUrl, expect.objectContaining({ credentials: "include" }));
    });
    await settleRequests();

    expectNoDashboardInviteSearch(fetchMock);
  });

  it("ignores an invite capability answer that arrives after the schedule is published", async () => {
    let resolveParticipants: (response: Response) => void = () => undefined;
    const fetchMock = weekOneDashboardFetchMock({
      participants: () =>
        new Promise<Response>((resolve) => {
          resolveParticipants = resolve;
        })
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    fireEvent.click(await within(schedule).findByRole("button", { name: "Generate schedule" }));
    await fireConfirmStep("Generate schedule");
    expect(await within(schedule).findByText(weekShown(/Week \d of 3/))).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(weekOneParticipantsUrl, expect.objectContaining({ credentials: "include" }));

    await act(async () => {
      resolveParticipants(participantsResponse(true));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expectNoDashboardInviteSearch(fetchMock);
  });

  it("hides the open Dashboard member invite search once generating publishes the schedule", async () => {
    const fetchMock = weekOneDashboardFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    expect(await screen.findByLabelText("Members")).toBeTruthy();
    const schedule = screen.getByLabelText("Current season schedule");
    fireEvent.click(await within(schedule).findByRole("button", { name: "Generate schedule" }));
    await fireConfirmStep("Generate schedule");
    expect(await within(schedule).findByText(weekShown(/Week \d of 3/))).toBeTruthy();
    await settleRequests();

    expect(screen.queryByLabelText("Members")).toBeNull();
  });

  it("sets the main table match from the current-season schedule", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "schedule.write"]))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({
            active_participant_count: 4,
            lifecycle_phase: "regular_season",
            name: "Current Season",
            status: "active"
          }),
          current_week_label: "Week 2",
          members: [
            {
              user: { id: "user-1", username: "commish", display_name: "Commissioner" },
              position: 1,
              match_record: "2-0",
              total_card_pool_count: 52
            },
            {
              user: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              position: 2,
              match_record: "1-1",
              total_card_pool_count: 48
            },
            {
              user: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
              position: 3,
              match_record: "1-1",
              total_card_pool_count: 46
            },
            {
              user: { id: "user-4", username: "rootbinder", display_name: "Root Binder" },
              position: 4,
              match_record: "0-2",
              total_card_pool_count: 44
            }
          ]
        })
      )
      .mockResolvedValueOnce(
        scheduleEnvelope({
          matches: [
            {
              id: "match-1",
              round_number: 2,
              round_label: "Week 2",
              round_start_date: "2026-07-11",
              status: "scheduled",
              is_bye: false,
              is_main_table: true,
              player_one: { id: "user-1", username: "commish", display_name: "Commissioner" },
              player_two: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              bye_player: null,
              agreed_match_time_at: null,
              agreed_match_date: null,
              agreed_match_time_set_by_user_id: null,
              result_summary: null
            },
            {
              id: "match-2",
              round_number: 2,
              round_label: "Week 2",
              round_start_date: "2026-07-11",
              status: "scheduled",
              is_bye: false,
              is_main_table: false,
              player_one: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
              player_two: { id: "user-4", username: "rootbinder", display_name: "Root Binder" },
              bye_player: null,
              agreed_match_time_at: null,
              agreed_match_date: null,
              agreed_match_time_set_by_user_id: null,
              result_summary: null
            }
          ]
        })
      )
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          match: {
            id: "match-2",
            round_number: 2,
            round_label: "Week 2",
            round_start_date: "2026-07-11",
            status: "scheduled",
            is_bye: false,
            is_main_table: true,
            player_one: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
            player_two: { id: "user-4", username: "rootbinder", display_name: "Root Binder" },
            bye_player: null,
            agreed_match_time_at: null,
            agreed_match_date: null,
            agreed_match_time_set_by_user_id: null,
            result_summary: null
          }
        })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    const schedule = await screen.findByLabelText("Current season schedule");
    expect(await within(schedule).findByText(weekShown("Week 3 of 3"))).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Previous week" }));
    const firstMainTable = within(schedule).getByRole("switch", {
      name: "Main table Commissioner vs Ember Mage"
    }) as HTMLInputElement;
    const secondMainTable = within(schedule).getByRole("switch", {
      name: "Main table Sent Mage vs Root Binder"
    }) as HTMLInputElement;
    expect(firstMainTable.checked).toBe(true);
    expect(secondMainTable.checked).toBe(false);

    fireEvent.click(secondMainTable);
    await fireConfirmStep("Set main table");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/schedule/matches/match-2/main-table",
        expect.objectContaining({
          body: JSON.stringify({ is_main_table: true }),
          method: "PUT"
        })
      );
    });
    // The message is a toast now, not inline text (#361).
    expect((await screen.findByText("Main table updated.")).closest(".psl-toast-notification")).toBeTruthy();
    expect(within(schedule).queryByText("Main table updated.")).toBeNull();
    expect(firstMainTable.checked).toBe(false);
    expect(secondMainTable.checked).toBe(true);
  });

  it("opens Create a Season as its own Commissioner page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(commissionerDashboardResponse())
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner");

    await screen.findByLabelText("Commissioner portal sections");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    fireEvent.click(
      within(screen.getByLabelText("Commissioner portal sections")).getByRole("button", { name: "Create a Season" })
    );

    expect(await screen.findByLabelText("Saved drafts")).toBeTruthy();

    const portalSections = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(portalSections).getByRole("button", { name: "Dashboard" }).getAttribute("aria-pressed")
    ).toBe("false");
    expect(
      within(portalSections).getByRole("button", { name: "Create a Season" }).getAttribute("aria-pressed")
    ).toBe("true");
    expect(screen.queryByRole("heading", { name: "Dashboard" })).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });
  });

  it("routes directly to the Create a Season Commissioner page", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    expect(await screen.findByLabelText("Saved drafts")).toBeTruthy();

    const portalSections = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(portalSections).getByRole("button", { name: "Create a Season" }).getAttribute("aria-pressed")
    ).toBe("true");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
  });

  it("renders Upcoming Seasons required fields and confirms edited optional settings", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write"]))
      .mockResolvedValueOnce(
        upcomingListResponse([
          seasonDetail({
            active_participant_count: 1,
            lifecycle_phase: "scheduled",
            name: "Upcoming Season",
            pending_invite_count: 1,
            season_pack_count: 1,
            status: "scheduled"
          })
        ])
      )
      .mockResolvedValueOnce(inviteSearchResponse())
      // Opened again after it was collapsed.
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(jsonResponse({ error: { code: "season_locked", message: "Settings are locked." } }, { status: 409 }))
      .mockResolvedValueOnce(
        seasonEnvelope({
          active_participant_count: 1,
          lifecycle_phase: "scheduled",
          name: "Upcoming Season",
          participant_limit: 10,
          status: "scheduled"
        })
      );
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    expect((await screen.findAllByText("Upcoming Seasons")).length).toBeGreaterThanOrEqual(1);
    const portalSections = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(portalSections).getByRole("button", { name: "Upcoming Seasons" }).getAttribute("aria-pressed")
    ).toBe("true");
    expect((await screen.findAllByText("Upcoming Season")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("button", { name: "Expand upcoming season" }).getAttribute("aria-expanded")).toBe(
      "false"
    );
    const next = within(screen.getByLabelText("Next season"));
    expect(next.getByText("Sat, Jun 6, 2026")).toBeTruthy();
    expect(next.getByText("1 of 8 · 1 pending invite")).toBeTruthy();
    expect(screen.getByText("Foundations (FDN)")).toBeTruthy();
    expect(screen.getByText("Starts Sat, Jun 6")).toBeTruthy();
    expect(screen.getByText("1 / 8")).toBeTruthy();
    // Singular and plural agree (#686).
    expect(screen.getByText("1 pending invite")).toBeTruthy();
    expect(screen.queryByLabelText("Search members")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    expect(screen.getByRole("button", { name: "Collapse upcoming season" }).getAttribute("aria-expanded")).toBe("true");
    const settings = within(screen.getByRole("region", { name: "Settings" }));
    const fact = (label: string) => settings.getByText(label).nextElementSibling?.textContent;
    expect(fact("Primary deck set")).toBe("Foundations (FDN)");
    expect(fact("Week starts on")).toBe("Saturday");
    expect(fact("Regular season")).toBe("Jun 6 – Aug 29");
    expect(fact("Playoffs")).toBe("Sep 5 – Sep 12");
    expect(fact("Participant limit")).toBe("8 members");
    expect(fact("Packs")).toBe("6 to start · 1 in season");
    expect(settings.queryByLabelText("Participant limit")).toBeNull();
    expect(settings.getByText("Playoffs: all players make the playoffs. With 8 players: an 8-player bracket.")).toBeTruthy();
    expect(await screen.findByText("embermage")).toBeTruthy();
    // Upcoming Seasons is an h2 under the navbar's h1; the open season an h3, its parts h4s (#684).
    expect(headingProblems()).toEqual([]);
    expect(screen.getByRole("heading", { level: 2, name: "Upcoming Seasons" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Collapse upcoming season" }));
    expect(screen.getByRole("button", { name: "Expand upcoming season" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "Settings" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));

    const editButton = screen.getByRole("button", { name: "Edit settings" });
    // Text, not a pencil icon (#730).
    expect(editButton.textContent).toBe("Edit");
    // The shared focus ring shows on the toggle, also while the pointer is over it (#699).
    expect(cascadedValue(editButton, "outline", [":hover", ":focus-visible"])).toBe("2px solid var(--focus-ring)");
    fireEvent.click(editButton);
    const seasonPacksHelpId = screen.getByLabelText("Season packs").getAttribute("aria-describedby");
    expect(document.getElementById(seasonPacksHelpId ?? "")?.textContent).toBe("Include 1 pack per bye week.");
    expect(screen.getByLabelText("Initial pack count").getAttribute("aria-describedby")).toBeNull();

    const participantLimit = screen.getByLabelText("Participant limit") as HTMLSelectElement;
    fireEvent.change(participantLimit, { target: { value: "9" } });
    expect(screen.queryByLabelText("Playoff slots")).toBeNull();
    expect(
      screen.getByText("All players make the playoffs. With 9 players: play-in 8 vs 9, then an 8-player bracket.")
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const cancelDialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    fireEvent.click(within(cancelDialog).getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Participant limit") as HTMLSelectElement).value).toBe("9");

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const discardDialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    fireEvent.click(within(discardDialog).getByRole("button", { name: "Discard changes" }));
    expect(screen.queryByLabelText("Participant limit")).toBeNull();
    expect(screen.getByText("1 / 8")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "10" } });
    // Leaving with the edit unsaved asks first; Stay keeps it (#361).
    fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to this form. Leave without saving?")).toBeTruthy();
    fireEvent.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect((screen.getByLabelText("Participant limit") as HTMLSelectElement).value).toBe("10");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const confirmDialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    // The shared layout: Cancel, Discard changes, and Save changes; an error stays in the dialog (#361).
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Save changes" }));
    expect(await within(confirmDialog).findByText("Settings are locked.")).toBeTruthy();
    expect(screen.queryByText("Upcoming season settings saved.")).toBeNull();
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Save Upcoming Season changes" })).toBeNull();

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({
          body: expect.stringContaining("\"participant_limit\":10"),
          method: "PUT"
        })
      );
    });
    // The unused playoff_slots value goes back unchanged, so a locked season still saves.
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/settings",
      expect.objectContaining({ body: expect.stringContaining("\"playoff_slots\":4") })
    );
    expect(screen.getByText("1 / 10")).toBeTruthy();
  });

  it("keeps the edits on Escape in the Save Upcoming Season changes dialog, unsaved and not discarded (#729)", async () => {
    const save = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write"]);
      }
      if (url.includes("/seasons/commissioner/upcoming")) {
        return upcomingListResponse();
      }
      if (url.endsWith("/seasons/season-1/settings") && init?.method === "PUT") {
        return save.promise;
      }
      return jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
    });
    globalThis.fetch = openSeasonFetch(fetchMock);
    const saves = () => fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT").length;
    const user = userEvent.setup();
    const openSaveDialog = async () => {
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      return screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    };
    const escapeKeepsEdits = async () => {
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((screen.getByLabelText("Participant limit") as HTMLSelectElement).value).toBe("9");
    };

    renderAt("/commissioner/upcoming-seasons");
    await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    await user.click(screen.getByRole("button", { name: "Edit settings" }));
    await user.selectOptions(screen.getByLabelText("Participant limit"), "9");

    await openSaveDialog();
    await escapeKeepsEdits();
    expect(saves()).toBe(0);

    const dialog = await openSaveDialog();
    await user.click(within(dialog).getByRole("button", { name: "Save changes" }));
    // The buttons are off while it runs, which would drop the focus to the page in a browser.
    expect(document.activeElement).toBe(dialog);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBe(dialog);
    await answerLate(
      save.answer,
      jsonResponse({ error: { code: "season_locked", message: "Settings are locked." } }, { status: 409 })
    );
    expect(within(dialog).getByText("Settings are locked.")).toBeTruthy();
    await escapeKeepsEdits();
    expect(saves()).toBe(1);
  });

  it("saves the shared default for an upcoming setting with no number, as Create a Season and Manage Season do", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(
        seasonEnvelope({
          active_participant_count: 1,
          lifecycle_phase: "scheduled",
          name: "Upcoming Season",
          status: "scheduled"
        })
      );
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    // A value a select does not list leaves the field empty.
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Deck minimum size"), { target: { value: "" } });
    // A cleared pack box saves the default too, not 0 (#642).
    fireEvent.change(screen.getByLabelText("Initial pack count"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "" } });
    expect(screen.getByText("All players make the playoffs. With 8 players: an 8-player bracket.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const confirmDialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Save changes" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({ method: "PUT" })
      );
    });
    const saveCall = fetchMock.mock.calls.find(([url]) => url === "/api/v1/seasons/season-1/settings");
    expect(JSON.parse(String((saveCall?.[1] as RequestInit).body))).toMatchObject({
      deck_minimum_size: SEASON_SETTING_DEFAULTS.deckMinimumSize,
      initial_pack_count: SEASON_SETTING_DEFAULTS.initialPackCount,
      participant_limit: SEASON_SETTING_DEFAULTS.participantLimit,
      season_pack_count: SEASON_SETTING_DEFAULTS.seasonPackCount
    });
  });

  it("offers 0 to 20 Season packs and Additional set packs in the upcoming season editor", async () => {
    // #459: both share one list; Initial pack count keeps 6 to 10.
    const draftFavorites = { id: "set-2", code: "dft", name: "Draft Favorites" };
    const upcoming = seasonDetail({
      active_participant_count: 1,
      additional_selected_set_ids: ["set-2"],
      additional_selected_sets: [draftFavorites],
      lifecycle_phase: "scheduled",
      name: "Upcoming Season",
      secondary_selected_set: draftFavorites,
      secondary_selected_set_id: "set-2",
      status: "scheduled"
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockImplementation((url: string) =>
        Promise.resolve().then(() =>
          url.includes("/seasons/commissioner/upcoming")
            ? upcomingListResponse([upcoming])
            : jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 })
        )
      );
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));

    const optionsOf = (label: string) =>
      Array.from((screen.getByLabelText(label) as HTMLSelectElement).options).map((option) => option.value);
    const packOptions = Array.from({ length: 21 }, (_, count) => String(count));
    expect(optionsOf("Season packs")).toEqual(packOptions);
    expect(optionsOf("Additional set packs")).toEqual(packOptions);
    expect(optionsOf("Initial pack count")).toEqual(["6", "7", "8", "9", "10"]);
  });

  function scheduleNotFoundResponse(): Response {
    return jsonResponse(
      { error: { code: "schedule_not_found", message: "Schedule was not found." } },
      { status: 404 }
    );
  }

  function internalErrorResponse(): Response {
    return jsonResponse({ error: { code: "internal_error", message: "Internal error." } }, { status: 500 });
  }

  it("shows no schedule message and offers Generate schedule without autogenerating when no schedule exists", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    const schedule = screen.getByLabelText("Pairings");
    expect(await within(schedule).findByText("No schedule yet.")).toBeTruthy();
    expect(within(schedule).getByRole("button", { name: "Generate schedule" })).toBeTruthy();
    expect(screen.queryByText("We could not load your session. Please try again.")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/seasons/season-1/schedule?view=published",
      expect.objectContaining({ credentials: "include" })
    );
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/schedule/draft/generate",
      expect.anything()
    );
  });

  it("shows a published schedule read-only, with no Generate schedule or Shuffle schedule (#725)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(scheduleEnvelope());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    const schedule = screen.getByLabelText("Pairings");

    const table = await within(schedule).findByRole("table", { name: "Week 1 pairings" });
    expect(within(schedule).getByText(weekShown("Week 1 of 3"))).toBeTruthy();
    fireEvent.click(within(schedule).getByRole("button", { name: "Next week" }));
    expect(within(table).getByText("Commissioner vs Ember Mage")).toBeTruthy();
    expect(within(schedule).queryByText("No schedule yet.")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(within(schedule).queryByRole("button", { name: "Generate schedule" })).toBeNull();
    expect(within(schedule).queryByRole("button", { name: "Shuffle schedule" })).toBeNull();
  });

  it.each([
    // The settings' locks still ask the published view (AID-888).
    ["draft", () => [internalErrorResponse(), scheduleNotFoundResponse()]],
    ["published", () => [scheduleNotFoundResponse(), internalErrorResponse()]]
  ])("shows the error, and no Generate schedule, when the %s schedule can't be loaded (#725)", async (_view, scheduleResponses) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse());
    for (const response of scheduleResponses()) {
      fetchMock.mockResolvedValueOnce(response);
    }
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    const schedule = screen.getByLabelText("Pairings");

    expect(await screen.findByText("The schedule couldn't be loaded.")).toBeTruthy();
    expect(within(schedule).queryByRole("table")).toBeNull();
    expect(within(schedule).queryByRole("button", { name: "Generate schedule" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3 + scheduleResponses().length);
  });

  it("generates the first draft schedule and opens it for shuffling", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(upcomingDraftScheduleResponse());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    const schedule = screen.getByLabelText("Pairings");
    const generate = await within(schedule).findByRole("button", { name: "Generate schedule" });
    expect(within(schedule).queryByRole("button", { name: "Shuffle schedule" })).toBeNull();

    fireEvent.click(generate);
    const step = await findStepDialog("Generate schedule");
    expect(within(step).getByRole("button", { name: "Generate schedule" }).className).not.toContain("is-danger");
    await fireConfirmStep("Generate schedule");
    expect(generate.hasAttribute("disabled")).toBe(true);

    expect(await within(schedule).findByText("Commissioner vs Ember Mage")).toBeTruthy();
    expect(await screen.findByText("Schedule generated.")).toBeTruthy();
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/season-1/schedule/draft/generate",
      expect.objectContaining({ body: JSON.stringify({ replace_existing: false }), method: "POST" })
    );
    expect(within(schedule).queryByText("No schedule yet.")).toBeNull();
    expect(within(schedule).queryByRole("button", { name: "Generate schedule" })).toBeNull();
    expect(within(schedule).getByRole("button", { name: "Shuffle schedule" }).hasAttribute("disabled")).toBe(false);
  });

  it("keeps the newly opened season's schedule when an earlier season's generate finishes", async () => {
    let resolveGenerate: (response: Response) => void = () => undefined;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]))
      .mockResolvedValueOnce(
        upcomingListResponse([
          seasonDetail({
            id: "season-1",
            lifecycle_phase: "scheduled",
            name: "July League",
            season_start_date: "2026-07-04",
            status: "scheduled"
          }),
          seasonDetail({
            id: "season-2",
            lifecycle_phase: "scheduled",
            name: "August League",
            season_start_date: "2026-08-01",
            status: "scheduled"
          })
        ])
      )
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          resolveGenerate = resolve;
        })
      )
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    const [julyExpand] = await screen.findAllByRole("button", { name: "Expand upcoming season" });
    fireEvent.click(julyExpand);
    const julySchedule = screen.getByLabelText("Pairings");
    fireEvent.click(await within(julySchedule).findByRole("button", { name: "Generate schedule" }));
    await fireConfirmStep("Generate schedule");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/schedule/draft/generate",
        expect.objectContaining({ method: "POST" })
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    const augustSchedule = screen.getByLabelText("Pairings");
    expect(await within(augustSchedule).findByText("No schedule yet.")).toBeTruthy();
    expect(fetchMock).toHaveBeenNthCalledWith(
      9,
      "/api/v1/seasons/season-2/schedule?view=published",
      expect.objectContaining({ credentials: "include" })
    );

    await act(async () => {
      resolveGenerate(upcomingDraftScheduleResponse());
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(augustSchedule).queryByText("Commissioner vs Ember Mage")).toBeNull();
    expect(screen.queryByText("Schedule generated.")).toBeNull();
    expect(within(augustSchedule).getByText("No schedule yet.")).toBeTruthy();
    expect(within(augustSchedule).getByRole("button", { name: "Generate schedule" }).hasAttribute("disabled")).toBe(false);
    expect(within(augustSchedule).queryByRole("button", { name: "Shuffle schedule" })).toBeNull();
  });

  it.each([
    ["schedule", upcomingDraftScheduleResponse],
    ["failure", () => jsonResponse({ detail: "Server error" }, { status: 500 })]
  ])("keeps an earlier season's late schedule %s out of the newly opened season", async (_, lateAnswer) => {
    const julySchedule = deferredResponse();
    const augustDraft = deferredResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]))
      .mockResolvedValueOnce(julyAndAugustUpcomingResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockReturnValueOnce(julySchedule.promise)
      // Each season's published view, asked beside its draft for the settings' locks (AID-888).
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockReturnValueOnce(augustDraft.promise)
      .mockResolvedValueOnce(scheduleNotFoundResponse());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    const [julyExpand] = await screen.findAllByRole("button", { name: "Expand upcoming season" });
    fireEvent.click(julyExpand);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons/season-1/schedule?view=draft",
        expect.objectContaining({ credentials: "include" })
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    const augustSchedule = screen.getByLabelText("Pairings");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        7,
        "/api/v1/seasons/season-2/schedule?view=draft",
        expect.objectContaining({ credentials: "include" })
      );
    });

    await answerLate(julySchedule.answer, lateAnswer());
    expectScheduleLoading(augustSchedule);

    await answerLate(augustDraft.answer, scheduleNotFoundResponse());
    expect(await within(augustSchedule).findByText("No schedule yet.")).toBeTruthy();
    expect(within(augustSchedule).queryByText("Commissioner vs Ember Mage")).toBeNull();
    expect(screen.queryByText("The schedule couldn't be loaded.")).toBeNull();
    expect(within(augustSchedule).getByRole("button", { name: "Generate schedule" }).hasAttribute("disabled")).toBe(false);
  });

  // Collapsing and reopening a season starts a second load for the same season.
  async function loadOneSeasonScheduleTwice() {
    const firstLoad = deferredResponse();
    const reopenedLoad = deferredResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockReturnValueOnce(firstLoad.promise)
      // Each load's published view, asked beside its draft for the settings' locks (AID-888).
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockReturnValueOnce(reopenedLoad.promise)
      .mockResolvedValueOnce(scheduleNotFoundResponse());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(5);
    });
    fireEvent.click(screen.getByRole("button", { name: "Collapse upcoming season" }));
    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    const schedule = screen.getByLabelText("Pairings");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        7,
        "/api/v1/seasons/season-1/schedule?view=draft",
        expect.objectContaining({ credentials: "include" })
      );
    });
    return { firstLoad, reopenedLoad, schedule };
  }

  it("keeps a reopened season's schedule when the earlier load fails after it", async () => {
    const { firstLoad, reopenedLoad, schedule } = await loadOneSeasonScheduleTwice();

    await answerLate(reopenedLoad.answer, upcomingDraftScheduleResponse());
    expect(await within(schedule).findByText("Commissioner vs Ember Mage")).toBeTruthy();
    await answerLate(firstLoad.answer, jsonResponse({ detail: "Server error" }, { status: 500 }));

    expect(screen.queryByText("The schedule couldn't be loaded.")).toBeNull();
    expect(within(schedule).getByText("Commissioner vs Ember Mage")).toBeTruthy();
  });

  it.each([
    ["schedule", upcomingDraftScheduleResponse],
    ["failure", () => jsonResponse({ detail: "Server error" }, { status: 500 })]
  ])("keeps a reopened season's schedule loading when the earlier load's %s arrives first", async (_, lateAnswer) => {
    const { firstLoad, reopenedLoad, schedule } = await loadOneSeasonScheduleTwice();

    await answerLate(firstLoad.answer, lateAnswer());
    expectScheduleLoading(schedule);

    await answerLate(reopenedLoad.answer, upcomingDraftScheduleResponse());
    expect(await within(schedule).findByText("Commissioner vs Ember Mage")).toBeTruthy();
    expect(screen.queryByText("The schedule couldn't be loaded.")).toBeNull();
    expect(within(schedule).getByRole("button", { name: "Shuffle schedule" }).hasAttribute("disabled")).toBe(false);
  });

  it("does not offer Generate schedule to a user who can read but not write schedules", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.read"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(scheduleNotFoundResponse());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    const schedule = screen.getByLabelText("Pairings");

    expect(await within(schedule).findByText("No schedule yet.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(within(schedule).queryByRole("button", { name: "Generate schedule" })).toBeNull();
  });

  // Shuffle needs Schedule write at the server too, like Generate (#728).
  it("does not offer Shuffle schedule to a user who can read but not write schedules", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.read"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(upcomingDraftScheduleResponse());
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    const schedule = screen.getByLabelText("Pairings");

    expect(await within(schedule).findByText("Commissioner vs Ember Mage")).toBeTruthy();
    expect(within(schedule).queryByRole("button", { name: "Shuffle schedule" })).toBeNull();
  });

  it("loads an upcoming draft schedule and confirms shuffle changes", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        verifiedUserResponse(["season_settings.write", "season_invites.write", "schedule.write"])
      )
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(upcomingDraftScheduleResponse())
      // The published view, asked beside the draft for the settings' locks (AID-888).
      .mockResolvedValueOnce(scheduleNotFoundResponse())
      .mockResolvedValueOnce(
        upcomingDraftScheduleResponse({
          matches: [
            {
              id: "match-3",
              round_number: 1,
              round_label: "Week 1",
              round_start_date: "2026-06-06",
              status: "scheduled",
              is_bye: false,
              is_main_table: false,
              player_one: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
              player_two: { id: "user-1", username: "commish", display_name: "Commissioner" },
              bye_player: null,
              agreed_match_time_at: null,
              agreed_match_date: null,
              agreed_match_time_set_by_user_id: null
            }
          ]
        })
      );
    globalThis.fetch = openSeasonFetch(fetchMock, true);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    const members = screen.getByLabelText("Members");
    const schedule = screen.getByLabelText("Pairings");
    expect(members.compareDocumentPosition(schedule) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(await within(schedule).findByText("Commissioner vs Ember Mage")).toBeTruthy();
    expect(within(schedule).getByText(weekShown("Week 1 of 3"))).toBeTruthy();
    expect(within(schedule).queryByText("Ember Mage vs Sent Mage")).toBeNull();
    expect(within(schedule).queryByRole("button", { name: "Generate schedule" })).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons/season-1/schedule?view=draft",
        expect.objectContaining({ credentials: "include" })
      );
    });

    fireEvent.click(await within(schedule).findByRole("button", { name: "Next week" }));
    expect(within(schedule).getByText("Ember Mage vs Sent Mage")).toBeTruthy();
    expect(within(schedule).queryByText("Commissioner vs Ember Mage")).toBeNull();

    fireEvent.click(within(schedule).getByRole("button", { name: "Shuffle schedule" }));
    const shuffleDialog = await findStepDialog("Shuffle schedule");
    expect(within(shuffleDialog).getByText("Replace this draft round robin with a shuffled version?")).toBeTruthy();
    expect(within(shuffleDialog).getByRole("button", { name: "Shuffle schedule" }).className).toContain("is-danger");
    expect(fetchMock).toHaveBeenCalledTimes(5);
    fireEvent.click(within(shuffleDialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Shuffle schedule" })).toBeNull();

    fireEvent.click(within(schedule).getByRole("button", { name: "Shuffle schedule" }));
    await fireConfirmStep("Shuffle schedule");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-1/schedule/draft/shuffle",
        expect.objectContaining({
          body: JSON.stringify({ replace_existing: true }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("Schedule shuffled.")).toBeTruthy();
    expect(within(schedule).getByText("Sent Mage vs Commissioner")).toBeTruthy();
  });

  it("shows all upcoming seasons as collapsed rows ordered by regular season start date", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write"]))
      .mockResolvedValueOnce(upcomingListResponse([
        seasonDetail({
          id: "season-early",
          active_participant_count: 1,
          lifecycle_phase: "scheduled",
          name: "July League",
          season_start_date: "2026-07-04",
          status: "scheduled"
        }),
        seasonDetail({
          id: "season-late",
          active_participant_count: 2,
          lifecycle_phase: "scheduled",
          name: "August League",
          participant_limit: 10,
          season_start_date: "2026-08-01",
          status: "scheduled"
        })
      ]));
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    expect((await screen.findAllByText("July League")).length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("August League").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Sat, Jul 4, 2026").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Starts Sat, Aug 1")).toBeTruthy();
    expect(screen.getByText("1 / 8")).toBeTruthy();
    expect(screen.getByText("2 / 10")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Expand upcoming season" })).toHaveLength(2);
    expect(screen.getAllByText("Foundations (FDN)").length).toBeGreaterThanOrEqual(2);

    const julyRowName = screen.getAllByText("July League").at(-1)!;
    const augustRowName = screen.getAllByText("August League").at(-1)!;
    expect(julyRowName.compareDocumentPosition(augustRowName) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("updates a row's pending invite and seat counts from the server after an invite is sent or canceled (#725)", async () => {
    beforeTheSeason();
    const counts = { active_participant_count: 1, pending_invite_count: 1 };
    const upcomingSeason = () =>
      seasonDetail({ lifecycle_phase: "scheduled", name: "Upcoming Season", status: "scheduled", ...counts });
    const invite = (id: string, invitee: Record<string, string>, status: string) => ({
      invite: {
        id,
        season_id: "season-1",
        invitee,
        invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
        status,
        expires_at: "2026-07-01T12:00:00Z",
        sent_at: "2026-06-25T12:00:00Z",
        resent_at: null,
        accepted_at: null,
        declined_at: null,
        canceled_at: status === "canceled" ? "2026-06-25T13:00:00Z" : null,
        available_actions: []
      }
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write", "season_invites.write"]);
      }
      if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse([upcomingSeason()]);
      }
      if (url.startsWith("/api/v1/seasons/season-1/invites/search")) {
        return inviteSearchResponse();
      }
      if (url === "/api/v1/seasons/season-1/invites" && init?.method === "POST") {
        // Another player accepted meanwhile: the seat count is the server's, not worked out here.
        Object.assign(counts, { active_participant_count: 2, pending_invite_count: 2 });
        return jsonResponse(invite("invite-1", { id: "user-2", username: "embermage", display_name: "Ember Mage" }, "pending"), {
          status: 201
        });
      }
      if (url === "/api/v1/seasons/season-1/invites/invite-sent/cancel") {
        Object.assign(counts, { pending_invite_count: 1 });
        return jsonResponse(invite("invite-sent", { id: "user-3", username: "sentmage", display_name: "Sent Mage" }, "canceled"));
      }
      if (url === "/api/v1/seasons/season-1") {
        return seasonEnvelope(upcomingSeason());
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    const participants = (await screen.findByText("Players", { selector: ".psl-commissioner-queue-label" })).parentElement!;
    expect(within(participants).getByText("1 / 8")).toBeTruthy();
    expect(within(participants).getByText("1 pending invite")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    fireEvent.click(await screen.findByRole("button", { name: "Invite embermage" }));
    await fireConfirmStep("Send invite");

    expect(await within(participants).findByText("2 pending invites")).toBeTruthy();
    expect(within(participants).getByText("2 / 8")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel invite sentmage" }));
    await fireConfirmStep("Cancel invite");

    expect(await within(participants).findByText("1 pending invite")).toBeTruthy();
    expect(within(participants).getByText("2 / 8")).toBeTruthy();
  });

  // #951: a sent invite whose answer is lost was still made. The server keeps one pending invite per player, so the
  // retry must find that invite instead of failing. #972: the retry says "A pending invite already exists."
  it("finds the invite a first send made when its answer was lost (#972: the retry says a pending invite already exists)", async () => {
    beforeTheSeason();
    let sentInvite: Record<string, unknown> | null = null;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write", "season_invites.write"]);
      }
      if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse([
          seasonDetail({
            lifecycle_phase: "scheduled",
            name: "Upcoming Season",
            pending_invite_count: sentInvite ? 1 : 0,
            status: "scheduled"
          })
        ]);
      }
      if (url.startsWith("/api/v1/seasons/season-1/invites/search")) {
        return jsonResponse({
          items: [
            sentInvite
              ? { user_id: "user-2", username: "embermage", invite_id: "invite-1", invite_status: "pending", can_invite: false }
              : { user_id: "user-2", username: "embermage", invite_id: null, invite_status: "inviteable", can_invite: true }
          ],
          pagination: { limit: 25, offset: 0, has_more: false }
        });
      }
      if (url === "/api/v1/seasons/season-1/invites" && init?.method === "POST") {
        if (sentInvite) {
          return jsonResponse(
            { error: { code: "invite_already_pending", message: "A pending invite already exists." } },
            { status: 409 }
          );
        }
        sentInvite = {
          id: "invite-1",
          season_id: "season-1",
          invitee: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
          invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
          status: "pending",
          expires_at: "2026-07-01T12:00:00Z",
          sent_at: "2026-06-25T12:00:00Z",
          resent_at: null,
          accepted_at: null,
          declined_at: null,
          canceled_at: null,
          available_actions: []
        };
        return jsonResponse({ invite: sentInvite }, { status: 201 });
      }
      if (url === "/api/v1/seasons/season-1") {
        return seasonEnvelope({
          lifecycle_phase: "scheduled",
          name: "Upcoming Season",
          pending_invite_count: sentInvite ? 1 : 0,
          status: "scheduled"
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);
    renderAt("/commissioner/upcoming-seasons");
    const participants = (await screen.findByText("Players", { selector: ".psl-commissioner-queue-label" })).parentElement!;
    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    // Only the first send is held: the retry reaches the server and its answer lands.
    const lost = holdAnswers(
      (url, init) => url === "/api/v1/seasons/season-1/invites" && init?.method === "POST" && lost.length === 0
    );

    fireEvent.click(await screen.findByRole("button", { name: "Invite embermage" }));
    await fireConfirmStep("Send invite");
    await waitFor(() => expect(lost).toHaveLength(1));
    await lost[0].lose();
    expect(sentInvite).not.toBeNull();
    expect(await within(await findStepDialog("Send invite")).findByRole("alert")).toBeTruthy();

    await fireConfirmStep("Send invite");
    // The retry settles: its step closes, or it says why the retry failed.
    await waitFor(() => expect(screen.queryByRole("dialog")?.getAttribute("aria-busy") ?? null).toBeNull());
    await knownFailure(
      "#972",
      async () => {
        const refusal = screen.queryByRole("dialog")?.querySelector('[role="alert"]')?.textContent ?? null;
        expect(refusal, `the retry was refused: ${refusal}`).toBeNull();
        expect(await screen.findByText("Invite sent to embermage.")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Cancel invite embermage" })).toBeTruthy();
        expect(within(participants).getByText("1 pending invite")).toBeTruthy();
      },
      /A pending invite already exists\./
    );
  });

  it.each([
    ["answer", () => seasonEnvelope({ active_participant_count: 4, lifecycle_phase: "scheduled", name: "Upcoming Season", pending_invite_count: 2, status: "scheduled" })],
    ["error", () => jsonResponse({ error: { code: "internal_error", message: "Internal error." } }, { status: 500 })]
  ])("keeps the saved settings' counts when an older count reload's %s arrives after the save (#725)", async (_kind, lateResponse) => {
    const countReload = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write", "season_invites.write"]);
      }
      if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse([
          seasonDetail({ active_participant_count: 4, lifecycle_phase: "scheduled", name: "Upcoming Season", pending_invite_count: 1, status: "scheduled" })
        ]);
      }
      if (url.startsWith("/api/v1/seasons/season-1/invites/search")) {
        return inviteSearchResponse();
      }
      if (url === "/api/v1/seasons/season-1/invites" && init?.method === "POST") {
        return jsonResponse(
          {
            invite: {
              id: "invite-1",
              season_id: "season-1",
              invitee: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
              invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
              status: "pending",
              expires_at: "2026-07-01T12:00:00Z",
              sent_at: "2026-06-25T12:00:00Z",
              resent_at: null,
              accepted_at: null,
              declined_at: null,
              canceled_at: null,
              available_actions: []
            }
          },
          { status: 201 }
        );
      }
      if (url === "/api/v1/seasons/season-1") {
        return countReload.promise;
      }
      if (url === "/api/v1/seasons/season-1/settings" && init?.method === "PUT") {
        // The commissioner no longer takes a seat.
        return seasonEnvelope({
          active_participant_count: 3,
          include_commissioner_as_member: false,
          lifecycle_phase: "scheduled",
          name: "Upcoming Season",
          pending_invite_count: 3,
          status: "scheduled"
        });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    const participants = (await screen.findByText("Players", { selector: ".psl-commissioner-queue-label" })).parentElement!;
    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    fireEvent.click(await screen.findByRole("button", { name: "Invite embermage" }));
    await fireConfirmStep("Send invite");
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input) === "/api/v1/seasons/season-1")).toBe(true);
    });

    // The count reload is still out when the save lands.
    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    // Include me as a member is locked: the season's start date has passed, so a locked field keeps its saved value (AID-882).
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "16" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(within(screen.getByRole("dialog", { name: "Save Upcoming Season changes" })).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    expect(within(participants).getByText("3 / 8")).toBeTruthy();

    await answerLate(countReload.answer, lateResponse());

    expect(within(participants).getByText("3 / 8")).toBeTruthy();
    expect(within(participants).getByText("3 pending invites")).toBeTruthy();
    expect(within(screen.getByLabelText("Next season")).getByText("3 of 8 · 3 pending invites")).toBeTruthy();
    expect(screen.queryByText("Pending invite and seat counts could not be refreshed.")).toBeNull();
  });

  it("shows what each row's publish blockers leave to do, and never Ready to publish (#725)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(
        upcomingListResponse([
          // can_publish says nothing on this page, which has no Publish.
          seasonDetail({ id: "season-a", lifecycle_phase: "scheduled", name: "July League", status: "scheduled" }),
          seasonDetail({
            can_publish: false,
            id: "season-b",
            lifecycle_phase: "scheduled",
            name: "August League",
            publish_blockers: ["season_already_published"],
            status: "scheduled"
          }),
          seasonDetail({
            can_publish: false,
            id: "season-c",
            lifecycle_phase: "published_incomplete",
            name: "Undated League",
            playoff_end_date: null,
            publish_blockers: ["season_start_date_required", "playoff_end_date_required"],
            season_start_date: null,
            status: "scheduled"
          })
        ])
      ) as unknown as typeof fetch;

    renderAt("/commissioner/upcoming-seasons");

    const labels = await screen.findAllByText("Status", { selector: ".psl-commissioner-queue-label" });
    expect(labels.map((label) => label.parentElement?.textContent)).toEqual([
      "Status Published",
      "Status Published",
      "Status Published, setup incompleteNeeds: start date, playoff dates"
    ]);
    expect(screen.queryByText("Ready to publish")).toBeNull();
    expect(screen.queryByText("Setup in progress")).toBeNull();
  });

  it("names the earliest dated season in the queue summary, also when an undated season comes first (#725)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(
        upcomingListResponse([
          seasonDetail({
            id: "season-undated",
            lifecycle_phase: "published_incomplete",
            name: "Undated League",
            season_start_date: null,
            status: "scheduled"
          }),
          seasonDetail({
            active_participant_count: 3,
            id: "season-august",
            lifecycle_phase: "scheduled",
            name: "August League",
            season_start_date: "2026-08-01",
            status: "scheduled"
          }),
          seasonDetail({
            active_participant_count: 2,
            id: "season-july",
            lifecycle_phase: "scheduled",
            name: "July League",
            season_start_date: "2026-07-04",
            status: "scheduled"
          })
        ])
      ) as unknown as typeof fetch;

    renderAt("/commissioner/upcoming-seasons");

    expect((await screen.findByLabelText("Next season")).textContent).toBe(
      "Next to startJuly LeagueStartsSat, Jul 4, 2026Seats filled2 of 8 · 0 pending invites"
    );
  });

  it("says in the queue summary when no upcoming season has a start date (#725)", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(
        upcomingListResponse([
          seasonDetail({
            lifecycle_phase: "published_incomplete",
            name: "Undated League",
            season_start_date: null,
            status: "scheduled"
          })
        ])
      ) as unknown as typeof fetch;

    renderAt("/commissioner/upcoming-seasons");

    expect((await screen.findByLabelText("Next season")).textContent).toBe(
      "Next to startNo season has a start dateStartsNot setSeats filled—"
    );
  });

  it("saves edited settings from Save changes in the editor after its confirm step, and Discard drops them (#725)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write"]);
      }
      if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse();
      }
      if (url.startsWith("/api/v1/seasons/season-1/invites/search")) {
        return inviteSearchResponse();
      }
      if (url === "/api/v1/seasons/season-1/settings" && init?.method === "PUT") {
        return seasonEnvelope({ lifecycle_phase: "scheduled", name: "Upcoming Season", participant_limit: 10, status: "scheduled" });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    // Nothing to save until a setting changes.
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByLabelText("Participant limit")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Save Upcoming Season changes" })).toBeNull();
    expect(screen.getByText("1 / 8")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    expect((screen.getByLabelText("Participant limit") as HTMLSelectElement).value).toBe("8");
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));

    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/settings",
      expect.objectContaining({ body: expect.stringContaining("\"participant_limit\":10"), method: "PUT" })
    );
    expect(screen.queryByLabelText("Participant limit")).toBeNull();
    expect(screen.getByText("1 / 10")).toBeTruthy();
  });

  it("refuses an edit of settings another device changed since the list loaded, and reloads that season (#909)", async () => {
    const server = settingsServer({ lifecycle_phase: "scheduled", name: "Upcoming Season", status: "scheduled" });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write"]);
      }
      if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse([server.season]);
      }
      if (url.startsWith("/api/v1/seasons/season-1/invites/search")) {
        return inviteSearchResponse();
      }
      if (url === "/api/v1/seasons/season-1" && method === "GET") {
        return jsonResponse({ season: server.season });
      }
      if (url === "/api/v1/seasons/season-1/settings" && method === "PUT") {
        return server.save(JSON.parse(String(init?.body)));
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    // Edit starts from the list, which loaded before another device saved a new deck minimum.
    server.changeElsewhere({ deck_minimum_size: 60 });
    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));

    expect(await within(dialog).findByText(SETTINGS_STALE)).toBeTruthy();
    expect(server.season).toMatchObject({ deck_minimum_size: 60, participant_limit: 8 });
    // The row shows the season as it is now, with nothing left to save.
    expect(screen.getByText("60 cards")).toBeTruthy();
    expect(screen.queryByLabelText("Participant limit")).toBeNull();
    expect((within(dialog).getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Save Upcoming Season changes" })).getByRole("button", { name: "Save changes" })
    );
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    expect(server.season).toMatchObject({ deck_minimum_size: 60, participant_limit: 10 });
  });

  it("names the edited season in the save dialog when another page's season is opened, and Cancel keeps its edits (#725)", async () => {
    const league = (index: number) =>
      seasonDetail({
        id: `season-${index}`,
        lifecycle_phase: "scheduled",
        name: `League ${String(index).padStart(3, "0")}`,
        season_start_date: new Date(Date.UTC(2027, 0, index)).toISOString().slice(0, 10),
        status: "scheduled"
      });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write"]);
      }
      if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return jsonResponse({
          items: Array.from({ length: 26 }, (_, index) => league(index + 1)),
          pagination: { limit: 100, offset: 0, has_more: false }
        });
      }
      if (url.includes("/invites/search")) {
        return inviteSearchResponse();
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click((await screen.findAllByRole("button", { name: "Expand upcoming season" }))[0]);
    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Next seasons" }));
    expect(screen.getByText("League 026")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Expand upcoming season" })[0]);

    const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    expect(within(dialog).getByText("Save edited optional settings for League 001?")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Save Upcoming Season changes" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Previous seasons" }));
    expect((screen.getByLabelText("Participant limit") as HTMLSelectElement).value).toBe("10");
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/settings"), expect.anything());
  });

  // The save dialog checks the edits themselves, so a row closed or on another page can't send one the server refuses.
  describe("a published season's removed date in the save dialog (#911)", () => {
    function upcomingFetch(items?: Record<string, unknown>[]) {
      return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url.includes("/auth/me")) {
          return verifiedUserResponse(["season_settings.write"]);
        }
        if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
          return upcomingListResponse(items);
        }
        if (url.includes("/invites/search")) {
          return inviteSearchResponse();
        }
        if (url === "/api/v1/seasons/season-1/settings" && method === "PUT") {
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          return seasonEnvelope({ ...(items?.[0] ?? {}), participant_limit: body.participant_limit });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });
    }

    function saveFromTheDialog() {
      const dialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
      return dialog;
    }

    it("names the removed date, keeps the edits and sends nothing when the row closes", async () => {
      beforeTheSeason();
      const fetchMock = upcomingFetch();
      globalThis.fetch = openSeasonFetch(fetchMock);

      renderAt("/commissioner/upcoming-seasons");

      fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
      fireEvent.change(screen.getByLabelText("Regular season end date"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Collapse upcoming season" }));
      const dialog = saveFromTheDialog();

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Regular season end date can't be removed once the season is published."
      );
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect((screen.getByLabelText("Regular season end date") as HTMLInputElement).value).toBe("");
      expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/settings"), expect.anything());

      // Discard still drops the edit.
      fireEvent.click(screen.getByRole("button", { name: "Collapse upcoming season" }));
      fireEvent.click(
        within(screen.getByRole("dialog", { name: "Save Upcoming Season changes" })).getByRole("button", {
          name: "Discard changes"
        })
      );
      expect(screen.queryByLabelText("Regular season end date")).toBeNull();
    });

    it("names the removed date when the edited row is on another page", async () => {
      beforeTheSeason();
      const leagues = Array.from({ length: 26 }, (_, index) =>
        seasonDetail({
          id: `season-${index + 1}`,
          lifecycle_phase: "scheduled",
          name: `League ${String(index + 1).padStart(3, "0")}`,
          season_start_date: new Date(Date.UTC(2026, 5, 6 + index * 7)).toISOString().slice(0, 10),
          status: "scheduled"
        })
      );
      const fetchMock = upcomingFetch(leagues);
      globalThis.fetch = openSeasonFetch(fetchMock);

      renderAt("/commissioner/upcoming-seasons");

      fireEvent.click((await screen.findAllByRole("button", { name: "Expand upcoming season" }))[0]);
      fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
      fireEvent.change(screen.getByLabelText("Playoff end date"), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Next seasons" }));
      expect(screen.queryByLabelText("Playoff end date")).toBeNull();
      fireEvent.click(screen.getAllByRole("button", { name: "Expand upcoming season" })[0]);
      const dialog = saveFromTheDialog();

      expect((await within(dialog).findByRole("alert")).textContent).toBe(
        "Playoff end date can't be removed once the season is published."
      );
      expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/settings"), expect.anything());
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      fireEvent.click(screen.getByRole("button", { name: "Previous seasons" }));
      expect((screen.getByLabelText("Playoff end date") as HTMLInputElement).value).toBe("");
    });

    it("still saves another edit of a season that never had a playoff end", async () => {
      beforeTheSeason();
      const legacy = seasonDetail({
        lifecycle_phase: "scheduled",
        name: "Upcoming Season",
        playoff_end_date: null,
        status: "scheduled"
      });
      const fetchMock = upcomingFetch([legacy]);
      globalThis.fetch = openSeasonFetch(fetchMock);

      renderAt("/commissioner/upcoming-seasons");

      fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
      fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "10" } });
      fireEvent.click(screen.getByRole("button", { name: "Collapse upcoming season" }));
      saveFromTheDialog();

      expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
      const puts = fetchMock.mock.calls.filter(([, init]) => init?.method === "PUT");
      expect(puts.map(([, init]) => JSON.parse(String(init?.body)) as unknown)).toEqual([
        expect.objectContaining({ participant_limit: 10, playoff_end_date: null })
      ]);
    });
  });

  const leaveAndComeBack: [string, () => void][] = [
    [
      "paging away and back",
      () => {
        fireEvent.click(screen.getByRole("button", { name: "Next seasons" }));
        fireEvent.click(screen.getByRole("button", { name: "Previous seasons" }));
      }
    ],
    [
      "Find season hiding it and clearing",
      () => {
        const find = screen.getByRole("searchbox", { name: "Find season" });
        fireEvent.change(find, { target: { value: "League 026" } });
        fireEvent.change(find, { target: { value: "" } });
      }
    ]
  ];
  it.each(
    leaveAndComeBack.flatMap(([way, comeBack]) => [
      [way, "no published schedule", comeBack, () => scheduleNotFoundResponse(), "excluded"] as const,
      [way, "a published schedule", comeBack, () => scheduleEnvelope(), "included"] as const
    ])
  )(
    "keeps edits through the schedule check after %s, and after %s locks only what it fixes (AID-885)",
    async (_way, _answer, comeBack, answer, included) => {
      // The include field locks once the first row's season starts (2027-01-01), so the edit needs a date before it.
      beforeTheSeason();
      const league = (index: number) =>
        seasonDetail({
          id: `season-${index}`,
          lifecycle_phase: "scheduled",
          name: `League ${String(index).padStart(3, "0")}`,
          season_start_date: new Date(Date.UTC(2027, 0, index)).toISOString().slice(0, 10),
          status: "scheduled"
        });
      const published = deferredResponse();
      let isBack = false;
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/auth/me")) {
          return verifiedUserResponse(["season_settings.write"]);
        }
        if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
          return jsonResponse({
            items: Array.from({ length: 26 }, (_, index) => league(index + 1)),
            pagination: { limit: 100, offset: 0, has_more: false }
          });
        }
        if (url.includes("/invites/search")) {
          return inviteSearchResponse();
        }
        if (url.includes("/schedule?view=")) {
          return isBack && url.endsWith("view=published") ? published.promise : scheduleNotFoundResponse();
        }
        throw new Error(`Unexpected request: ${url}`);
      });
      globalThis.fetch = openSeasonFetch(fetchMock, true);
      const include = () => screen.getByLabelText("Include me as a member") as HTMLSelectElement;
      const packs = () => screen.getByLabelText("Season packs") as HTMLSelectElement;
      const save = () => screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement;

      renderAt("/commissioner/upcoming-seasons");

      fireEvent.click((await screen.findAllByRole("button", { name: "Expand upcoming season" }))[0]);
      fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
      await waitFor(() => expect(include().disabled).toBe(false));
      fireEvent.change(include(), { target: { value: "excluded" } });
      fireEvent.change(packs(), { target: { value: "16" } });
      isBack = true;
      comeBack();

      // The row checks the schedule again: the field is off but keeps its edit, and Save waits for the answer.
      expect([include().disabled, include().value, packs().value, save().disabled]).toEqual([true, "excluded", "16", true]);
      await answerLate(published.answer, answer());

      await waitFor(() => expect(save().disabled).toBe(false));
      expect([include().value, packs().value]).toEqual([included, "16"]);
      expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/settings"), expect.anything());
    }
  );

  it("searches members on Enter in the member search box (#725)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write", "season_invites.write"]);
      }
      if (url.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse();
      }
      if (url.startsWith("/api/v1/seasons/season-1/invites/search")) {
        return inviteSearchResponse();
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);
    const user = userEvent.setup();

    renderAt("/commissioner/upcoming-seasons");

    await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    expect(await screen.findByText("embermage")).toBeTruthy();
    await user.type(screen.getByLabelText("Search members"), "ember{Enter}");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/invites/search?q=ember&limit=100&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });
  });

  it("loads every page of upcoming seasons and pages the list by 25 (#725)", async () => {
    const league = (index: number) =>
      seasonDetail({
        id: `season-${index}`,
        lifecycle_phase: "scheduled",
        name: `League ${String(index).padStart(3, "0")}`,
        season_start_date: new Date(Date.UTC(2027, 0, index)).toISOString().slice(0, 10),
        status: "scheduled"
      });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write"]);
      }
      if (url === "/api/v1/seasons/commissioner/upcoming?limit=100&offset=0") {
        return jsonResponse({
          items: Array.from({ length: 100 }, (_, index) => league(index + 1)),
          pagination: { limit: 100, offset: 0, has_more: true }
        });
      }
      if (url === "/api/v1/seasons/commissioner/upcoming?limit=100&offset=100") {
        return jsonResponse({ items: [league(101)], pagination: { limit: 100, offset: 100, has_more: false } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    globalThis.fetch = openSeasonFetch(fetchMock);
    const user = userEvent.setup();

    renderAt("/commissioner/upcoming-seasons");

    expect(await screen.findByText("1–25 of 101 seasons")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Expand upcoming season" })).toHaveLength(25);
    expect(screen.getAllByText("League 001").length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText("League 026")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Next seasons" }));

    expect(screen.getByText("26–50 of 101 seasons")).toBeTruthy();
    expect(screen.getByText("League 026")).toBeTruthy();
    // The summary still covers every season, not only this page.
    expect(within(screen.getByLabelText("Next season")).getByText("League 001")).toBeTruthy();

    // Finding a season starts again from the first page.
    await user.type(screen.getByLabelText("Find season"), "League 101");
    expect(screen.getByText("League 101")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Expand upcoming season" })).toHaveLength(1);
    expect(screen.getByText("1 of 101 seasons")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next seasons" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("cancels an upcoming season from its danger zone after two confirmations (#678)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        verifiedUserResponse(["season_settings.write", "season_invites.write", "season_lifecycle.write"])
      )
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(jsonResponse({ error: { code: "season_locked", message: "This season cannot be canceled now." } }, { status: 409 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    // Apart from the row's Manage season and Edit rules, and red.
    const cancelSeason = screen.getByRole("button", { name: "Cancel season" });
    expect(cancelSeason.closest(".psl-commissioner-danger-zone")).toBeTruthy();
    expect(cancelSeason.className).toContain("is-danger is-outlined");
    fireEvent.click(cancelSeason);

    const firstDialog = screen.getByRole("dialog", { name: "Cancel Upcoming Season" });
    expect(within(firstDialog).getByText(/cancel and delete/i)).toBeTruthy();
    fireEvent.click(within(firstDialog).getByRole("button", { name: "Continue" }));

    const finalDialog = screen.getByRole("dialog", { name: "Cancel Upcoming Season Permanently" });
    expect(within(finalDialog).getByText("This can't be undone in the app.")).toBeTruthy();
    expect(within(finalDialog).getByRole("button", { name: "Cancel and delete season" }).className).toContain("is-danger");
    fireEvent.click(within(finalDialog).getByRole("button", { name: "Cancel and delete season" }));
    // A failure stays in the dialog with the error (#361).
    expect(await within(finalDialog).findByText("This season cannot be canceled now.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: /Permanently/ })).toBeTruthy();
    fireEvent.click(within(finalDialog).getByRole("button", { name: "Cancel and delete season" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        5,
        "/api/v1/seasons/season-1/cancel",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(await screen.findByText("Upcoming season canceled.")).toBeTruthy();
    expect(screen.getByText("No upcoming seasons.")).toBeTruthy();
    expect(screen.queryByText("Upcoming Season")).toBeNull();
  });

  it("searches invite candidates by username while showing usernames and supports partial invite sends", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(jsonResponse({
        invite: {
          id: "invite-sent",
          season_id: "season-1",
          invitee: { id: "user-3", username: "sentmage", display_name: "Sent Mage" },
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
      }))
      // Each invite change reloads the row's counts (#725).
      .mockResolvedValueOnce(seasonEnvelope({ lifecycle_phase: "scheduled", name: "Upcoming Season", status: "scheduled" }))
      .mockResolvedValueOnce(jsonResponse({
        invite: {
          id: "invite-1",
          season_id: "season-1",
          invitee: { id: "user-2", username: "embermage", display_name: "Ember Mage" },
          invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
          status: "pending",
          expires_at: "2026-07-01T12:00:00Z",
          sent_at: "2026-06-25T12:00:00Z",
          resent_at: null,
          accepted_at: null,
          declined_at: null,
          canceled_at: null,
          available_actions: []
        }
      }, { status: 201 }))
      .mockResolvedValueOnce(seasonEnvelope({ lifecycle_phase: "scheduled", name: "Upcoming Season", status: "scheduled" }))
      .mockResolvedValueOnce(jsonResponse({
        invite: {
          id: "invite-2",
          season_id: "season-1",
          invitee: { id: "user-5", username: "declinedmage", display_name: "Declined Mage" },
          invited_by: { id: "user-1", username: "commish", display_name: "Commissioner" },
          status: "pending",
          expires_at: "2026-07-01T12:00:00Z",
          sent_at: "2026-06-25T12:00:00Z",
          resent_at: null,
          accepted_at: null,
          declined_at: null,
          canceled_at: null,
          available_actions: []
        }
      }, { status: 201 }))
      .mockResolvedValueOnce(jsonResponse({ error: { code: "season_capacity_full", message: "Season is full." } }, { status: 409 }))
      .mockResolvedValueOnce(seasonEnvelope({ lifecycle_phase: "scheduled", name: "Upcoming Season", status: "scheduled" }));
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    await screen.findAllByText("Upcoming Seasons");
    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    expect(await screen.findByText("embermage")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "ember@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/invites/search?limit=100&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/invites/search?q=ember%40example.test&limit=100&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });

    expect(await screen.findByText("embermage")).toBeTruthy();
    expect(screen.getByText("sentmage")).toBeTruthy();
    expect(screen.getByText("acceptedmage")).toBeTruthy();
    expect(screen.getByText("declinedmage")).toBeTruthy();
    expect(screen.queryByText("ember@example.test")).toBeNull();
    expect(screen.queryByText("Ember Mage")).toBeNull();
    const stateOf = (name: string) => screen.getByText(name).closest("li")!.querySelector(".psl-season-status")?.textContent;
    expect(screen.getByRole("button", { name: "Invite embermage" }).textContent).toBe("Invite");
    const pendingInvite = screen.getByRole("button", { name: "Cancel invite sentmage" });
    expect(pendingInvite.textContent).toBe("Cancel invite");
    expect(stateOf("sentmage")).toBe("Invite sent");
    expect(stateOf("acceptedmage")).toBe("Invite accepted");
    expect(screen.getByRole("button", { name: "Invite again declinedmage" }).textContent).toBe("Invite again");

    fireEvent.click(pendingInvite);
    const cancelDialog = await findStepDialog("Cancel invite");
    expect(within(cancelDialog).getByText("Cancel the invite to sentmage?")).toBeTruthy();
    expect(within(cancelDialog).getByRole("button", { name: "Cancel invite" }).className).toContain("is-danger");
    await fireConfirmStep("Cancel invite");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        5,
        "/api/v1/seasons/season-1/invites/invite-sent/cancel",
        expect.objectContaining({ method: "POST" })
      );
    });
    expect(await screen.findByText("Invite canceled for sentmage.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Invite sentmage" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Invite embermage" }));
    expect(within(await findStepDialog("Send invite")).getByText("Send a season invite to embermage?")).toBeTruthy();
    await fireConfirmStep("Send invite");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        7,
        "/api/v1/seasons/season-1/invites",
        expect.objectContaining({
          body: JSON.stringify({ invitee_user_id: "user-2" }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("Invite sent to embermage.")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("Select declinedmage"));
    fireEvent.click(screen.getByLabelText("Select failmage"));
    fireEvent.click(screen.getByRole("button", { name: "Send 2 invites" }));
    expect(within(await findStepDialog("Send 2 invites")).getByText("Send 2 invites?")).toBeTruthy();
    await fireConfirmStep("Send 2 invites");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        9,
        "/api/v1/seasons/season-1/invites",
        expect.objectContaining({
          body: JSON.stringify({ invitee_user_id: "user-5" }),
          method: "POST"
        })
      );
      expect(fetchMock).toHaveBeenNthCalledWith(
        10,
        "/api/v1/seasons/season-1/invites",
        expect.objectContaining({
          body: JSON.stringify({ invitee_user_id: "user-6" }),
          method: "POST"
        })
      );
    });
    expect(await screen.findByText("1 invite sent. 1 failed.")).toBeTruthy();
    // Only the invite that went through turns pending; the failed one can be retried.
    expect(screen.getByRole("button", { name: "Cancel invite declinedmage" })).toBeTruthy();
    expect(stateOf("declinedmage")).toBe("Invite sent");
    expect(screen.queryByRole("button", { name: "Invite again declinedmage" })).toBeNull();
    expect((screen.getByLabelText("Select declinedmage") as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Invite failmage" }) as HTMLButtonElement).disabled).toBe(false);
    const failedSelection = screen.getByLabelText("Select failmage") as HTMLInputElement;
    expect(failedSelection.disabled).toBe(false);
    expect(failedSelection.checked).toBe(false);
  });

  it("keeps the member search text and results when saved settings reload the season", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write"]))
      .mockResolvedValueOnce(upcomingListResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockResolvedValueOnce(inviteCandidateResponse("annabel"))
      .mockResolvedValueOnce(
        seasonEnvelope({ lifecycle_phase: "scheduled", name: "Upcoming Season", status: "scheduled" })
      )
      .mockResolvedValueOnce(inviteSearchResponse());
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    fireEvent.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
    expect(await screen.findByText("embermage")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "ann" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("annabel")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Edit settings" }));
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    const confirmDialog = screen.getByRole("dialog", { name: "Save Upcoming Season changes" });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Upcoming season settings saved.")).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect((screen.getByLabelText("Search members") as HTMLInputElement).value).toBe("ann");
    expect(screen.getByText("annabel")).toBeTruthy();
    expect(screen.queryByText("embermage")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it.each([
    ["answer", () => inviteCandidateResponse("annie")],
    ["failure", () => jsonResponse({ detail: "Server error" }, { status: 500 })]
  ])("shows only the latest member search when an earlier search's %s arrives last", async (_, lateAnswer) => {
    const firstSearch = deferredResponse();
    const latestSearch = deferredResponse();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_invites.write"]))
      .mockResolvedValueOnce(julyAndAugustUpcomingResponse())
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockReturnValueOnce(firstSearch.promise)
      .mockResolvedValueOnce(inviteSearchResponse())
      .mockReturnValueOnce(latestSearch.promise);
    globalThis.fetch = openSeasonFetch(fetchMock);

    renderAt("/commissioner/upcoming-seasons");

    const [julyExpand] = await screen.findAllByRole("button", { name: "Expand upcoming season" });
    fireEvent.click(julyExpand);
    expect(await screen.findByText("embermage")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "ann" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons/season-1/invites/search?q=ann&limit=100&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Expand upcoming season" }));
    expect(await screen.findByText("embermage")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Search members"), { target: { value: "anna" } });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        6,
        "/api/v1/seasons/season-2/invites/search?q=anna&limit=100&offset=0",
        expect.objectContaining({ credentials: "include" })
      );
    });

    await answerLate(firstSearch.answer, lateAnswer());
    expect(screen.queryByText("annie")).toBeNull();
    expect(screen.queryByText("Members could not be searched.")).toBeNull();
    expect(screen.getByRole("button", { name: "Search" }).hasAttribute("disabled")).toBe(true);

    await answerLate(latestSearch.answer, inviteCandidateResponse("annabel"));
    expect(await screen.findByText("annabel")).toBeTruthy();
    expect(screen.queryByText("annie")).toBeNull();
    expect(screen.queryByText("Members could not be searched.")).toBeNull();
    expect(screen.getByRole("button", { name: "Search" }).hasAttribute("disabled")).toBe(false);
  });

  it("saves a new season draft from the Create a Season form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockResolvedValueOnce(seasonEnvelope({ selected_set: null, selected_set_id: null }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const seasonName = (await screen.findByLabelText("Season name")) as HTMLInputElement;
    const includeCommissioner = screen.getByLabelText("Include me, the commissioner, as a member") as HTMLInputElement;
    expect(includeCommissioner.checked).toBe(true);
    fireEvent.click(includeCommissioner);
    fireEvent.change(seasonName, { target: { value: "Friday Sealed" } });
    fireEvent.click(await findEnabledButton("Save draft"));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons",
        expect.objectContaining({
          body: expect.stringContaining("\"initial_pack_count\":6"),
          method: "POST"
        })
      );
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons",
      expect.objectContaining({
        body: expect.stringContaining("\"include_commissioner_as_member\":false"),
        method: "POST"
      })
    );
    // The defaults start on their week start day, Saturday 2026-09-26, so they save unchanged (#600).
    expect(JSON.parse(String(fetchMock.mock.calls[3][1].body))).toMatchObject({
      season_start_date: "2026-09-26",
      week_start_day: "saturday"
    });
    expect(screen.getByText("Draft saved.")).toBeTruthy();
  });

  it("saves the shared default for a cleared pack box from the Create a Season form", async () => {
    // #642: an empty pack box saved 0 packs.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockResolvedValueOnce(seasonEnvelope());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Friday Sealed" } });
    // A value a select does not list leaves the field empty.
    fireEvent.change(screen.getByLabelText("Initial pack count"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "" } });
    fireEvent.click(await findEnabledButton("Save draft"));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(4, "/api/v1/seasons", expect.objectContaining({ method: "POST" }));
    });
    expect(JSON.parse(String(fetchMock.mock.calls[3][1].body))).toMatchObject({
      initial_pack_count: SEASON_SETTING_DEFAULTS.initialPackCount,
      season_pack_count: SEASON_SETTING_DEFAULTS.seasonPackCount
    });
  });

  it("reloads and updates a saved season draft from the Create a Season form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Saturday Sealed", season_pack_count: 14 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
      expect(savedDrafts.value).toBe("");
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    const seasonName = screen.getByLabelText("Season name") as HTMLInputElement;
    const initialPackCount = screen.getByLabelText("Initial pack count") as HTMLInputElement;
    const seasonPackCount = screen.getByLabelText("Season packs") as HTMLInputElement;

    expect(seasonName.value).toBe("Friday Sealed");
    expect(initialPackCount.value).toBe("6");
    expect(seasonPackCount.value).toBe("15");

    fireEvent.change(seasonName, { target: { value: "Saturday Sealed" } });
    fireEvent.change(seasonPackCount, { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({
          body: expect.stringContaining("\"season_pack_count\":14"),
          method: "PUT"
        })
      );
    });
    expect(screen.getByText("Draft saved.")).toBeTruthy();
  });

  it("refuses a draft save from a copy another device changed since it loaded, and loads the draft again (#909)", async () => {
    const server = settingsServer({});
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.includes("/auth/me")) {
        return verifiedUserResponse(["season_settings.write"]);
      }
      if (url === "/api/v1/seasons/defaults/create") {
        return createSeasonDefaultsResponse();
      }
      if (url.startsWith("/api/v1/seasons/drafts")) {
        return draftListResponse([server.season]);
      }
      if (url === "/api/v1/seasons/season-1" && method === "GET") {
        return jsonResponse({ season: server.season });
      }
      if (url === "/api/v1/seasons/season-1/settings" && method === "PUT") {
        return server.save(JSON.parse(String(init?.body)));
      }
      throw new Error(`Unexpected request: ${method} ${url}`);
    }) as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    // Another device saves a new deck minimum for the draft.
    server.changeElsewhere({ deck_minimum_size: 60 });
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");

    expect(await screen.findByText(SETTINGS_STALE)).toBeTruthy();
    expect(server.season).toMatchObject({ deck_minimum_size: 60, season_pack_count: 15 });
    // The form holds the draft as it is now.
    expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
    expect((screen.getByLabelText("Season packs") as HTMLInputElement).value).toBe("15");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Saved again from the reloaded draft, then once more with the version that save answered.
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");
    expect(await screen.findByText("Draft saved.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");
    await waitFor(() => {
      expect(server.season).toMatchObject({ deck_minimum_size: 60, participant_limit: 9, season_pack_count: 14 });
    });
  });

  it("marks publish-required fields and saves before publishing complete season drafts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Friday Sealed" }))
      .mockResolvedValueOnce(seasonEnvelope({
        lifecycle_phase: "scheduled",
        status: "scheduled"
      }))
      .mockResolvedValueOnce(upcomingListResponse([
        seasonDetail({
          lifecycle_phase: "scheduled",
          name: "Friday Sealed",
          status: "scheduled"
        })
      ]))
      .mockResolvedValueOnce(inviteSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { container } = renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
      expect(savedDrafts.value).toBe("");
    });

    const saveAndPublish = screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement;
    expect(saveAndPublish.disabled).toBe(true);
    expect(container.querySelectorAll(".psl-commissioner-required").length).toBe(7);

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    expect(saveAndPublish.disabled).toBe(false);

    fireEvent.click(saveAndPublish);
    await fireConfirmStep("Save and publish");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({ method: "PUT" })
      );
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/api/v1/seasons/season-1/publish",
      expect.objectContaining({ method: "POST" })
    );
    expect((await screen.findAllByText("Upcoming Seasons")).length).toBeGreaterThanOrEqual(1);
    expect((await screen.findAllByText("Friday Sealed")).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByLabelText("Saved drafts")).toBeNull();
    expect(screen.queryByRole("option", { name: "Friday Sealed" })).toBeNull();
    expect(await screen.findByText("Season saved and published.")).toBeTruthy();
  });

  it("opens the Dashboard after publishing a season that starts today", async () => {
    const activeSeason = { lifecycle_phase: "regular_season", status: "active" };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Friday Sealed" }))
      .mockResolvedValueOnce(seasonEnvelope(activeSeason))
      .mockResolvedValueOnce(
        commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail(activeSeason),
          current_week_label: "Week 1",
          members: []
        })
      )
      .mockResolvedValueOnce(scheduleEnvelope())
      .mockResolvedValueOnce(standingsResponse())
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    // An edited form publishes without the leave warning.
    fireEvent.change(screen.getByLabelText("Season name"), { target: { value: "Friday Sealed II" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and publish" }));
    await fireConfirmStep("Save and publish");

    expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    expect(await screen.findByText("Season saved and published.")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/api/v1/seasons/commissioner/dashboard",
      expect.objectContaining({ credentials: "include" })
    );
    const portalSections = screen.getByLabelText("Commissioner portal sections");
    expect(
      within(portalSections).getByRole("button", { name: "Dashboard" }).getAttribute("aria-pressed")
    ).toBe("true");
  });

  it("retries a failed publish of a new season by updating the season it created", async () => {
    const scheduled = { lifecycle_phase: "scheduled", status: "scheduled" };
    let publishAttempts = 0;
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockImplementation((path: string) => {
        if (path.startsWith("/api/v1/cards/sets/search")) {
          return Promise.resolve(setSearchResponse(new URL(path, "http://localhost").searchParams.get("q") ?? ""));
        }
        if (path === "/api/v1/seasons/season-1/publish") {
          publishAttempts += 1;
          return Promise.resolve(
            publishAttempts === 1 ? jsonResponse({ detail: "Server error" }, { status: 500 }) : seasonEnvelope(scheduled)
          );
        }
        if (path.startsWith("/api/v1/seasons/commissioner/upcoming")) {
          return Promise.resolve(upcomingListResponse([seasonDetail(scheduled)]));
        }
        return Promise.resolve(seasonEnvelope({ settings_version: "2026-05-25T12:00:00.123456Z" }));
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Friday Sealed" } });
    await user.click(screen.getByLabelText("Primary deck set"));
    await user.click(await screen.findByLabelText("Aetherdrift (DFT)"));
    fireEvent.change(screen.getByLabelText("Regular season end date"), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("Playoff end date"), { target: { value: "2026-12-19" } });
    await user.click(await findEnabledButton("Save and publish"));
    await fireConfirmStep("Save and publish");

    // The publish fails after the create, so the confirm step stays open for a retry (#636).
    const refused = await findStepDialog("Save and publish");
    await waitFor(() => {
      expect(within(refused).getByRole("alert")).toBeTruthy();
    });
    await fireConfirmStep("Save and publish");

    expect(await screen.findByText("Season saved and published.")).toBeTruthy();
    // The retry's settings save sends the version the create answered (#909).
    const retry = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(retry?.[1]?.body))).toMatchObject({ settings_version: "2026-05-25T12:00:00.123456Z" });
    const writes = fetchMock.mock.calls
      .filter(([, init]) => init?.method && init.method !== "GET")
      .map(([path, init]) => `${init.method} ${path}`);
    expect(writes).toEqual([
      "POST /api/v1/seasons",
      "POST /api/v1/seasons/season-1/publish",
      "PUT /api/v1/seasons/season-1/settings",
      "POST /api/v1/seasons/season-1/publish"
    ]);
  });

  it("blocks publishing when playoffs overlap the regular season", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
      expect(savedDrafts.value).toBe("");
    });

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    fireEvent.change(screen.getByLabelText("Playoff start date"), {
      target: { value: "2026-08-29" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Save and publish" }));

    // Next to its field, not in the banner at the top (#727).
    const reason = screen.getByText("Playoff start date must be after regular season end date.");
    expect(screen.getByLabelText("Playoff start date").getAttribute("aria-describedby")).toContain(reason.id);
    expect(reason.closest(".psl-match-inline")).toBeNull();
    expect((screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement).disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("clears unsaved Create a Season form edits after site confirmation without deleting drafts", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
      expect(savedDrafts.value).toBe("");
      expect((screen.getByLabelText("Season start date") as HTMLInputElement).value).toBe("2026-09-26");
    });

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    const seasonName = screen.getByLabelText("Season name") as HTMLInputElement;
    fireEvent.change(seasonName, { target: { value: "Changed Draft Name" } });

    fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
    const firstDialog = await findStepDialog("Clear draft");
    expect(within(firstDialog).getByText("Discard unsaved changes to this draft form? This clears the form and keeps any saved drafts unchanged.")).toBeTruthy();
    fireEvent.click(within(firstDialog).getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("Changed Draft Name");

    fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
    const confirmedDialog = await findStepDialog("Clear draft");
    fireEvent.click(within(confirmedDialog).getByRole("button", { name: "Clear draft" }));

    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Season start date") as HTMLInputElement).value).toBe("2026-09-26");
    expect(screen.queryByRole("heading", { name: "Friday Sealed" })).toBeNull();
    expect(screen.getByLabelText("Saved drafts")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("loads and deletes saved drafts from a dropdown with site confirmation", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
      expect(savedDrafts.value).toBe("");
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");

    const seasonName = screen.getByLabelText("Season name") as HTMLInputElement;
    expect(seasonName.value).toBe("Friday Sealed");
    expect(screen.queryByLabelText("Visibility")).toBeNull();
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(screen.queryByLabelText("Join policy")).toBeNull();

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Friday Sealed" });
    expect(within(dialog).getByText("Delete this season draft? This removes the saved draft and keeps published seasons unchanged. This can't be undone in the app.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Delete draft" }).className).toContain("is-danger");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Delete Friday Sealed" })).toBeNull();

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    const confirmedDialog = screen.getByRole("dialog", { name: "Delete Friday Sealed" });
    fireEvent.click(within(confirmedDialog).getByRole("button", { name: "Delete draft" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons/season-1/draft",
        expect.objectContaining({ method: "DELETE" })
      );
    });
    expect(screen.getByText("Draft deleted.")).toBeTruthy();
    expect(screen.getByLabelText("Saved drafts")).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Friday Sealed" })).toBeNull();
  });

  it("confirms Load, Clear draft and Save draft, says what changed, and warns before leaving an unsaved form", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: "season_name_taken", message: "That season name is taken." } }, { status: 409 })
      )
      .mockResolvedValueOnce(seasonEnvelope({ name: "Sunday Sealed", selected_set: null, selected_set_id: null }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => expect(savedDrafts.disabled).toBe(false));
    const seasonName = () => (screen.getByLabelText("Season name") as HTMLInputElement).value;

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    const loadDialog = await findStepDialog("Load draft");
    expect(within(loadDialog).getByText("Load draft Friday Sealed? It replaces what's in the form now.")).toBeTruthy();
    fireEvent.click(within(loadDialog).getByRole("button", { name: "Cancel" }));
    expect(seasonName()).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    expect(seasonName()).toBe("Friday Sealed");
    expect(await screen.findByText("Draft Friday Sealed loaded.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Season name"), { target: { value: "Changed Draft Name" } });
    // Leaving with the form unsaved asks first; Stay keeps the edits (#361).
    fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to this form. Leave without saving?")).toBeTruthy();
    fireEvent.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect(seasonName()).toBe("Changed Draft Name");

    fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
    const clearDialog = await findStepDialog("Clear draft");
    expect(within(clearDialog).getByRole("button", { name: "Clear draft" }).className).toContain("is-danger");
    await fireConfirmStep("Clear draft");
    expect(seasonName()).toBe("");
    expect(await screen.findByText("Draft form cleared.")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Season name"), { target: { value: "Sunday Sealed" } });
    fireEvent.click(await findEnabledButton("Save draft"));
    const saveDialog = await findStepDialog("Save draft");
    expect(within(saveDialog).getByText("Save the draft Sunday Sealed?")).toBeTruthy();
    fireEvent.click(within(saveDialog).getByRole("button", { name: "Cancel" }));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(seasonName()).toBe("Sunday Sealed");

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");
    expect(await within(await findStepDialog("Save draft")).findByText("That season name is taken.")).toBeTruthy();
    expect(screen.queryByText("Draft saved.")).toBeNull();
    await fireConfirmStep("Save draft");
    expect(await screen.findByText("Draft saved.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(seasonName()).toBe("Sunday Sealed");

    // Saved, so leaving no longer asks.
    await waitFor(() => expect(leaveWarns()).toBe(false));
    fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });

  it("cleans the Create a Season form controls and keeps a saved draft open", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]))
      .mockResolvedValueOnce(seasonEnvelope({ name: "Saturday Sealed" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
      expect(savedDrafts.value).toBe("");
    });

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");

    expect(savedDrafts.value).toBe("");
    expect(screen.getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("Friday Sealed");

    const participantLimit = screen.getByLabelText("Participant limit") as HTMLSelectElement;
    expect(participantLimit.tagName).toBe("SELECT");
    expect(Array.from(participantLimit.options).map((option) => option.value)).toEqual([
      "4",
      "5",
      "6",
      "7",
      "8",
      "9",
      "10",
      "11",
      "12"
    ]);
    expect(Array.from((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(["40", "60", "100"]);
    expect(Array.from((screen.getByLabelText("Max copies per card") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(["", "1", "2", "3", "4"]);
    expect(Array.from((screen.getByLabelText("Initial pack count") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(["6", "7", "8", "9", "10"]);
    // #459: Season packs and Additional set packs offer 0 to 20.
    const packOptions = Array.from({ length: 21 }, (_, count) => String(count));
    expect(Array.from((screen.getByLabelText("Season packs") as HTMLSelectElement).options).map(
      (option) => option.value
    )).toEqual(packOptions);
    const seasonPacksHelpId = screen.getByLabelText("Season packs").getAttribute("aria-describedby");
    expect(document.getElementById(seasonPacksHelpId ?? "")?.textContent).toBe("Include 1 pack per bye week.");
    expect(screen.getByLabelText("Initial pack count").getAttribute("aria-describedby")).toBeNull();

    expect(screen.getByLabelText("Primary deck set")).toBeTruthy();
    expect(screen.getByLabelText("Additional sets")).toBeTruthy();
    const additionalSetPacks = screen.getByLabelText("Additional set packs") as HTMLSelectElement;
    expect(additionalSetPacks.disabled).toBe(true);
    expect(Array.from(additionalSetPacks.options).map((option) => option.value)).toEqual(packOptions);

    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "20" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenNthCalledWith(
        4,
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({ body: expect.stringContaining("\"season_pack_count\":20"), method: "PUT" })
      );
    });
    expect(screen.getByText("Draft saved.")).toBeTruthy();
    // The form holds what the server returned, as after Load (#727).
    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("Saturday Sealed");
    expect((screen.getByLabelText("Season start date") as HTMLInputElement).value).toBe("2026-06-06");
    expect((screen.getByLabelText("Season packs") as HTMLInputElement).value).toBe("15");
    expect(screen.getByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
  });

  it("shows the playoff format for the picked participant limit", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()])) as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    // Every player makes the playoffs: a read-only line replaces the old Playoff slots field.
    expect(
      await screen.findByText("All players make the playoffs. With 8 players: an 8-player bracket.")
    ).toBeTruthy();
    expect(screen.queryByLabelText("Playoff slots")).toBeNull();
    expect(screen.getByLabelText("Primary deck set").textContent).toBe("Select set");
    fireEvent.change(screen.getByLabelText("Participant limit"), { target: { value: "9" } });
    expect(
      screen.getByText("All players make the playoffs. With 9 players: play-in 8 vs 9, then an 8-player bracket.")
    ).toBeTruthy();
  });

  it("uses vault-style grouped set dropdowns for single and additional set selection", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(setSearchResponse())
      .mockResolvedValueOnce(setSearchResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const pickedSets = () =>
      screen.getAllByRole("button", { name: /^Remove / }).map((chip) => chip.getAttribute("aria-label"));
    const primarySetPicker = await screen.findByLabelText("Primary deck set");
    fireEvent.click(primarySetPicker);

    await screen.findByRole("button", { name: "Expand Foundations sets" });
    expect(screen.queryByLabelText("Foundations")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand Foundations sets" }));
    const foundationsPrimary = screen.getByLabelText("Foundations (FDN)") as HTMLInputElement;
    fireEvent.click(foundationsPrimary);

    expect(screen.getByLabelText("Primary deck set").textContent).toContain("Foundations (FDN)");

    fireEvent.click(screen.getByLabelText("Primary deck set"));
    await screen.findByRole("button", { name: "Collapse Foundations sets" });
    expect((screen.getByLabelText("Foundations (FDN)") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Foundations Commander (FDC)") as HTMLInputElement).disabled).toBe(false);
    expect((screen.getByLabelText("Aetherdrift (DFT)") as HTMLInputElement).disabled).toBe(false);

    // Moving the focus to one list closes the other.
    await userEvent.setup().click(screen.getByLabelText("Additional sets"));
    await screen.findByRole("button", { name: "Expand Foundations sets" });
    const additionalGroup = screen.getByLabelText("Foundations") as HTMLInputElement;
    expect(additionalGroup.type).toBe("checkbox");
    fireEvent.click(additionalGroup);
    expect(pickedSets()).toEqual(["Remove Foundations (FDN)", "Remove Foundations Commander (FDC)"]);
    fireEvent.click(screen.getByRole("button", { name: "Expand Foundations sets" }));
    const checkbox = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
    expect(checkbox("Foundations (FDN)").checked).toBe(true);
    expect(checkbox("Foundations Commander (FDC)").checked).toBe(true);

    fireEvent.click(checkbox("Aetherdrift (DFT)"));
    expect(pickedSets()).toEqual([
      "Remove Foundations (FDN)",
      "Remove Foundations Commander (FDC)",
      "Remove Aetherdrift (DFT)"
    ]);
    expect((screen.getByLabelText("Additional set packs") as HTMLSelectElement).disabled).toBe(false);
  });

  it("replaces the primary deck set when another set is picked after the first", async () => {
    const fetchMock = createSeasonWithSetSearchFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Friday Sealed" } });
    await user.click(screen.getByLabelText("Primary deck set"));
    await user.click(await screen.findByRole("button", { name: "Expand Foundations sets" }));
    await user.click(screen.getByLabelText("Foundations (FDN)"));
    expect(screen.getByLabelText("Primary deck set").textContent).toContain("Foundations (FDN)");

    await user.click(screen.getByLabelText("Primary deck set"));
    expect((screen.getByLabelText("Filter primary deck set sets") as HTMLInputElement).value).toBe("");
    const aetherdrift = (await screen.findByLabelText("Aetherdrift (DFT)")) as HTMLInputElement;
    expect((screen.getByLabelText("Foundations (FDN)") as HTMLInputElement).checked).toBe(true);
    expect(aetherdrift.disabled).toBe(false);
    await user.click(aetherdrift);
    expect(screen.getByLabelText("Primary deck set").textContent).toContain("Aetherdrift (DFT)");

    await user.click(screen.getByLabelText("Primary deck set"));
    expect(((await screen.findByLabelText("Aetherdrift (DFT)")) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Foundations (FDN)") as HTMLInputElement).checked).toBe(false);

    await user.click(await findEnabledButton("Save draft"));
    await fireConfirmStep("Save draft");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons",
        expect.objectContaining({ body: expect.stringContaining("\"selected_set_id\":\"set-dft\""), method: "POST" })
      );
    });
  });

  it("lists sets after a draft is loaded and replaces the draft's primary set with a new pick", async () => {
    const fetchMock = createSeasonWithSetSearchFetchMock([
      seasonDetail({
        secondary_selected_set: { id: "set-fdc", code: "fdc", name: "Foundations Commander" },
        secondary_selected_set_id: "set-fdc"
      })
    ]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    expect(screen.getByLabelText("Primary deck set").textContent).toContain("Foundations (FDN)");

    await user.click(screen.getByLabelText("Additional sets"));
    expect((screen.getByLabelText("Filter additional sets sets") as HTMLInputElement).value).toBe("");
    expect(await screen.findByLabelText("Aetherdrift (DFT)")).toBeTruthy();

    await user.click(screen.getByLabelText("Primary deck set"));
    expect((screen.getByLabelText("Filter primary deck set sets") as HTMLInputElement).value).toBe("");
    const aetherdrift = (await screen.findByLabelText("Aetherdrift (DFT)")) as HTMLInputElement;
    expect(aetherdrift.disabled).toBe(false);
    await user.click(aetherdrift);
    expect(screen.getByLabelText("Primary deck set").textContent).toContain("Aetherdrift (DFT)");

    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({ body: expect.stringContaining("\"selected_set_id\":\"set-dft\""), method: "PUT" })
      );
    });
  });

  it("shows the server's reason when a draft's new set would hide pool cards (#622)", async () => {
    const hidesPoolCards = "Remove the pool cards outside the new sets before changing the season's sets.";
    const baseFetch = createSeasonWithSetSearchFetchMock([seasonDetail()]);
    const fetchMock = vi.fn((path: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? Promise.resolve(
            jsonResponse(
              { error: { code: "season_set_change_hides_pool_cards", message: hidesPoolCards } },
              { status: 422 }
            )
          )
        : baseFetch(path, init)
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    await user.click(screen.getByLabelText("Primary deck set"));
    await user.click(await screen.findByLabelText("Aetherdrift (DFT)"));

    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");

    const refused = await findStepDialog("Save draft");
    await waitFor(() => {
      expect(within(refused).getByRole("alert").textContent).toBe(hidesPoolCards);
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/settings",
      expect.objectContaining({ body: expect.stringContaining("\"selected_set_id\":\"set-dft\""), method: "PUT" })
    );
    expect(screen.queryByText("Draft saved.")).toBeNull();
  });

  it.each(["Primary deck set", "Additional sets"])(
    "keeps the %s picker open and the draft unsaved when Enter is pressed in its Filter sets box",
    async (pickerLabel) => {
      const fetchMock = createSeasonWithSetSearchFetchMock();
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");

      const seasonName = (await screen.findByLabelText("Season name")) as HTMLInputElement;
      fireEvent.change(seasonName, { target: { value: "Friday Sealed" } });
      await user.click(screen.getByLabelText(pickerLabel));
      const filterLabel = `Filter ${pickerLabel.toLowerCase()} sets`;
      await user.type(await screen.findByLabelText(filterLabel), "Foun{Enter}");

      expect(fetchMock).not.toHaveBeenCalledWith(
        "/api/v1/seasons",
        expect.objectContaining({ method: "POST" })
      );
      expect(screen.queryByText("Draft saved.")).toBeNull();
      expect(seasonName.value).toBe("Friday Sealed");
      expect(screen.getByLabelText(pickerLabel).getAttribute("aria-expanded")).toBe("true");
      expect((screen.getByLabelText(filterLabel) as HTMLInputElement).value).toBe("Foun");

      await user.click(await findEnabledButton("Save draft"));
      await fireConfirmStep("Save draft");

      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith(
          "/api/v1/seasons",
          expect.objectContaining({ method: "POST" })
        );
      });
      expect(await screen.findByText("Draft saved.")).toBeTruthy();
    }
  );

  it("shows no season name error when Enter is pressed in a Filter sets box of an unnamed draft", async () => {
    globalThis.fetch = createSeasonWithSetSearchFetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    // Season name is natively required, so a submit attempt flags it as invalid before the app check runs.
    const onSeasonNameInvalid = vi.fn();
    (await screen.findByLabelText("Season name")).addEventListener("invalid", onSeasonNameInvalid);
    await user.click(screen.getByLabelText("Primary deck set"));
    await user.type(await screen.findByLabelText("Filter primary deck set sets"), "Foun{Enter}");

    expect(onSeasonNameInvalid).not.toHaveBeenCalled();
    expect(screen.queryByText("Season name is required.")).toBeNull();
    expect((screen.getByLabelText("Filter primary deck set sets") as HTMLInputElement).value).toBe("Foun");
  });

  it("defaults Create a Season dates from backend availability and regular season end", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const seasonStartDate = (await screen.findByLabelText("Season start date")) as HTMLInputElement;
    const regularSeasonEndDate = screen.getByLabelText("Regular season end date") as HTMLInputElement;
    const playoffStartDate = screen.getByLabelText("Playoff start date") as HTMLInputElement;

    await waitFor(() => {
      expect(seasonStartDate.value).toBe("2026-09-26");
    });
    expect(playoffStartDate.value).toBe("");

    fireEvent.change(regularSeasonEndDate, { target: { value: "2026-12-05" } });
    expect(playoffStartDate.value).toBe("2026-12-06");

    fireEvent.change(playoffStartDate, { target: { value: "2026-12-12" } });
    fireEvent.change(regularSeasonEndDate, { target: { value: "2026-12-19" } });
    expect(playoffStartDate.value).toBe("2026-12-12");
  });

  it("explains catch-up when the season start date is in the past", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const catchUpHelp =
      "This date is in the past. The season opens in catch-up: you can build past weeks, and players can enter past results and Weekly Adds, until you finish catch-up.";

    renderAt("/commissioner/create-season");

    const seasonStartDate = (await screen.findByLabelText("Season start date")) as HTMLInputElement;
    await waitFor(() => {
      expect(seasonStartDate.value).toBe("2026-09-26");
    });
    fireEvent.change(seasonStartDate, { target: { value: "2020-01-04" } });

    const help = screen.getByText(catchUpHelp);
    expect(seasonStartDate.getAttribute("aria-describedby")).toBe(help.id);

    fireEvent.change(seasonStartDate, { target: { value: "2099-01-03" } });
    expect(screen.queryByText(catchUpHelp)).toBeNull();
    expect(seasonStartDate.getAttribute("aria-describedby")).toBeNull();
  });

  it("refuses a season start off its week start day before saving, as the server does (#600)", async () => {
    const offWeekStartDay = "The season must start on its week start day.";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockResolvedValueOnce(
        seasonEnvelope({ season_start_date: "2026-09-30", selected_set: null, selected_set_id: null, week_start_day: "wednesday" })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const seasonStartDate = (await screen.findByLabelText("Season start date")) as HTMLInputElement;
    await waitFor(() => {
      expect(seasonStartDate.value).toBe("2026-09-26");
    });
    expect(screen.queryByText(offWeekStartDay)).toBeNull();
    fireEvent.change(screen.getByLabelText("Season name"), { target: { value: "Wednesday Sealed" } });
    // Wednesday 2026-09-30, with weeks starting on Saturday.
    fireEvent.change(seasonStartDate, { target: { value: "2026-09-30" } });
    expect(screen.getByText(offWeekStartDay)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    expect(screen.getByText(offWeekStartDay)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);

    fireEvent.change(screen.getByLabelText("Week starts on"), { target: { value: "wednesday" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(screen.getByText("Draft saved.")).toBeTruthy();
    });
    expect(JSON.parse(String(fetchMock.mock.calls[3][1].body))).toMatchObject({
      season_start_date: "2026-09-30",
      week_start_day: "wednesday"
    });
    expect(screen.queryByText(offWeekStartDay)).toBeNull();
  });

  it("saves a loaded draft stored off its week start day when its start date and week start day stay (#600)", async () => {
    // Monday 2026-06-01 with Saturday weeks, saved before the rule; the server checks only a changed pair.
    const storedOffWeekStartDay = seasonDetail({ season_start_date: "2026-06-01" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([storedOffWeekStartDay]))
      .mockResolvedValueOnce(seasonEnvelope({ ...storedOffWeekStartDay, name: "Saturday Sealed" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    expect((screen.getByLabelText("Season start date") as HTMLInputElement).value).toBe("2026-06-01");
    expect(screen.queryByText("The season must start on its week start day.")).toBeNull();

    fireEvent.change(screen.getByLabelText("Season name"), { target: { value: "Saturday Sealed" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(screen.getByText("Draft saved.")).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/api/v1/seasons/season-1/settings",
      expect.objectContaining({ method: "PUT" })
    );
  });

  it("shows the server's reason when it refuses the season start (#600)", async () => {
    const offWeekStartDay = "The season must start on its week start day.";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: "season_start_not_on_week_start_day", message: offWeekStartDay } },
          { status: 422 }
        )
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Friday Sealed" } });
    fireEvent.click(await findEnabledButton("Save draft"));
    await fireConfirmStep("Save draft");

    const refused = await findStepDialog("Save draft");
    await waitFor(() => {
      expect(within(refused).getByRole("alert").textContent).toBe(offWeekStartDay);
    });
    expect(screen.queryByText("Draft saved.")).toBeNull();
  });

  it("lists what Save and publish still needs, with a Go to each field (#688)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const seasonStartDate = (await screen.findByLabelText("Season start date")) as HTMLInputElement;
    await waitFor(() => {
      expect(seasonStartDate.value).toBe("2026-09-26");
    });
    const saveAndPublish = screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement;
    expect(saveAndPublish.disabled).toBe(true);
    const checklist = screen.getByRole("region", { name: "Before you can publish" });
    expect(saveAndPublish.getAttribute("aria-describedby")).toBe(checklist.id);
    expect(within(checklist).getByText("5 left")).toBeTruthy();
    expect(publishChecklistRows(checklist)).toEqual([
      "Needed: Season name",
      "Needed: Primary deck set",
      "Done: Season start date",
      "Done: Season starts on its week start day",
      "Needed: Regular season end date",
      "Needed: Playoff start date",
      "Needed: Playoff end date",
      "Rule: Playoffs start after the regular season ends, and end on or after they start."
    ]);

    fireEvent.click(within(checklist).getByRole("button", { name: "Go to Regular season end date" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Regular season end date"));
    fireEvent.click(within(checklist).getByRole("button", { name: "Go to Primary deck set" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Primary deck set"));

    // The list follows the form; the regular season end fills in the playoff start.
    fireEvent.change(screen.getByLabelText("Season name"), { target: { value: "Friday Sealed" } });
    fireEvent.change(screen.getByLabelText("Regular season end date"), { target: { value: "2026-12-05" } });
    expect(within(checklist).getByText("2 left")).toBeTruthy();
    // Wednesday 2026-09-30 with Saturday weeks, and playoffs starting on the last regular season day.
    fireEvent.change(seasonStartDate, { target: { value: "2026-09-30" } });
    fireEvent.change(screen.getByLabelText("Playoff start date"), { target: { value: "2026-12-05" } });
    expect(within(checklist).getByText("4 left")).toBeTruthy();
    expect(publishChecklistRows(checklist)).toEqual([
      "Done: Season name",
      "Needed: Primary deck set",
      "Done: Season start date",
      "Needed: Season starts on its week start day",
      "Done: Regular season end date",
      "Done: Playoff start date",
      "Needed: Playoff end date",
      "Needed: Playoffs start after the regular season ends.",
      "Rule: Playoffs start after the regular season ends, and end on or after they start."
    ]);
    fireEvent.click(within(checklist).getByRole("button", { name: "Go to Season start date" }));
    expect(document.activeElement).toBe(seasonStartDate);

    // A pack count the form refuses is listed too, so the list never says less than the button.
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "3" } });
    expect(within(checklist).getByText("5 left")).toBeTruthy();
    expect(publishChecklistRows(checklist)).toContain("Needed: Initial pack count cannot exceed season packs.");
    fireEvent.click(within(checklist).getByRole("button", { name: "Go to Initial pack count" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Initial pack count"));
    expect(saveAndPublish.disabled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("says publishing needs the Season lifecycle permission instead of listing fields (#688)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const checklist = await screen.findByRole("region", { name: "Before you can publish" });
    expect(within(checklist).getByText("You need the Season lifecycle permission to publish.")).toBeTruthy();
    expect(within(checklist).queryAllByRole("listitem")).toEqual([]);
    const saveAndPublish = screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement;
    expect(saveAndPublish.disabled).toBe(true);
    expect(saveAndPublish.getAttribute("aria-describedby")).toBe(checklist.id);
  });

  it("tags the set pickers Pick one and Pick any under each picker, apart from its name (#688)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse());
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const primarySetPicker = await screen.findByLabelText("Primary deck set");
    const pickers: Array<[HTMLElement, string]> = [
      [primarySetPicker, "Pick one"],
      [screen.getByLabelText("Additional sets"), "Pick any"]
    ];
    for (const [picker, modeTag] of pickers) {
      const tag = document.getElementById(picker.getAttribute("aria-describedby") ?? "");
      expect(tag?.textContent).toBe(modeTag);
      // The set menu opens from a wrapper around the picker alone, so the tag sits below it.
      expect(picker.closest(".psl-filter-dropdown")).toBeTruthy();
      expect(tag?.closest(".psl-filter-dropdown")).toBeNull();
    }
    expect(screen.queryByText("Single-select")).toBeNull();
    expect(screen.queryByText("Multi-select")).toBeNull();
  });

  it("keeps Load and Delete off until a saved draft is chosen (#688)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(
        draftListResponse([seasonDetail(), seasonDetail({ id: "season-2", name: "Sunday Sealed" })])
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    const load = screen.getByRole("button", { name: "Load" }) as HTMLButtonElement;
    const remove = screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    expect([load.disabled, remove.disabled]).toEqual([true, true]);

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    expect([load.disabled, remove.disabled]).toEqual([false, false]);
    fireEvent.change(savedDrafts, { target: { value: "" } });
    expect([load.disabled, remove.disabled]).toEqual([true, true]);

    // Loading a draft, and deleting one, each clear the choice.
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(load);
    await fireConfirmStep("Load draft");
    expect(savedDrafts.value).toBe("");
    expect([load.disabled, remove.disabled]).toEqual([true, true]);

    fireEvent.change(savedDrafts, { target: { value: "season-2" } });
    fireEvent.click(remove);
    const deleteDialog = screen.getByRole("dialog", { name: "Delete Sunday Sealed" });
    fireEvent.click(within(deleteDialog).getByRole("button", { name: "Delete draft" }));
    expect(await screen.findByText("Draft deleted.")).toBeTruthy();
    expect(savedDrafts.value).toBe("");
    expect(screen.queryByRole("option", { name: "Sunday Sealed" })).toBeNull();
    expect([load.disabled, remove.disabled]).toEqual([true, true]);
  });

  it("words the week-day row by the start date: kept as saved, off the day, on it, or blank (#688)", async () => {
    // Monday 2026-06-01 with Saturday weeks, saved before the rule; the server checks only a changed pair (#600).
    const storedOffWeekStartDay = seasonDetail({ season_start_date: "2026-06-01" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([storedOffWeekStartDay]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");

    const checklist = screen.getByRole("region", { name: "Before you can publish" });
    const saveAndPublish = screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement;
    const seasonStartDate = screen.getByLabelText("Season start date");
    const weekDayRow = () => ({
      row: publishChecklistRows(checklist).find((row) => row.includes("week start day")),
      left: within(checklist).getByText(/ left$/).textContent,
      canPublish: !saveAndPublish.disabled
    });

    expect(weekDayRow()).toEqual({
      row: "Allowed: Starts off its week start day, kept as saved",
      left: "0 left",
      canPublish: true
    });
    // Tuesday 2026-06-02: a changed pair meets the rule.
    fireEvent.change(seasonStartDate, { target: { value: "2026-06-02" } });
    expect(weekDayRow()).toEqual({ row: "Needed: Season starts on its week start day", left: "1 left", canPublish: false });
    fireEvent.change(seasonStartDate, { target: { value: "2026-06-06" } });
    expect(weekDayRow()).toEqual({ row: "Done: Season starts on its week start day", left: "0 left", canPublish: true });
    // With no start date the rule has nothing to check yet; the start date row is the one needed.
    fireEvent.change(seasonStartDate, { target: { value: "" } });
    expect(weekDayRow()).toEqual({ row: "Rule: Season starts on its week start day", left: "1 left", canPublish: false });
    expect(publishChecklistRows(checklist)).toContain("Needed: Season start date");
  });

  it("closes an open set picker before Go moves to a field (#688)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockImplementation((path: string) =>
        Promise.resolve(setSearchResponse(new URL(path, "http://localhost").searchParams.get("q") ?? ""))
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const seasonStartDate = (await screen.findByLabelText("Season start date")) as HTMLInputElement;
    await waitFor(() => {
      expect(seasonStartDate.value).toBe("2026-09-26");
    });
    fireEvent.change(seasonStartDate, { target: { value: "" } });
    const primarySetPicker = screen.getByLabelText("Primary deck set");
    fireEvent.click(primarySetPicker);
    await screen.findByRole("button", { name: "Expand Foundations sets" });
    expect(primarySetPicker.getAttribute("aria-expanded")).toBe("true");

    const checklist = screen.getByRole("region", { name: "Before you can publish" });
    fireEvent.click(within(checklist).getByRole("button", { name: "Go to Season start date" }));

    expect(primarySetPicker.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByLabelText("Filter primary deck set sets")).toBeNull();
    expect(document.activeElement).toBe(seasonStartDate);
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method && init.method !== "GET")).toEqual([]);
  });

  it("starts the form over when the season a failed publish saved is deleted as a draft (#688)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse())
      .mockImplementation((path: string, init?: RequestInit) => {
        if (path.startsWith("/api/v1/cards/sets/search")) {
          return Promise.resolve(setSearchResponse(new URL(path, "http://localhost").searchParams.get("q") ?? ""));
        }
        if (path === "/api/v1/seasons/season-1/publish") {
          return Promise.resolve(jsonResponse({ detail: "Server error" }, { status: 500 }));
        }
        if (init?.method === "DELETE") {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return Promise.resolve(seasonEnvelope());
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Friday Sealed" } });
    await user.click(screen.getByLabelText("Primary deck set"));
    await user.click(await screen.findByLabelText("Aetherdrift (DFT)"));
    fireEvent.change(screen.getByLabelText("Regular season end date"), { target: { value: "2026-12-05" } });
    fireEvent.change(screen.getByLabelText("Playoff end date"), { target: { value: "2026-12-19" } });
    await user.click(await findEnabledButton("Save and publish"));
    await fireConfirmStep("Save and publish");
    // The create saved the season as a draft before the publish failed (#636).
    const refused = await findStepDialog("Save and publish");
    await waitFor(() => {
      expect(within(refused).getByRole("alert")).toBeTruthy();
    });
    fireEvent.click(within(refused).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Saved drafts"), { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await fireConfirmStep("Delete draft");

    expect(await screen.findByText("Draft deleted.")).toBeTruthy();
    // The deleted draft was the one in the form, so later saves can't go to a season that is gone.
    expect(screen.queryByRole("heading", { name: "Friday Sealed" })).toBeNull();
    expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("");
  });

  it("keeps Save and publish off for a complete draft without the Season lifecycle permission (#688)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
      .mockResolvedValueOnce(createSeasonDefaultsResponse())
      .mockResolvedValueOnce(draftListResponse([seasonDetail()]));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => {
      expect(savedDrafts.disabled).toBe(false);
    });
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");

    const checklist = screen.getByRole("region", { name: "Before you can publish" });
    expect(within(checklist).getByText("You need the Season lifecycle permission to publish.")).toBeTruthy();
    expect(within(checklist).queryAllByRole("listitem")).toEqual([]);
    expect((screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe("Create a Season's saved drafts and date order (#727)", () => {
    // Answers by path; a save answers with the settings it was sent, as the server does.
    function createPageFetchMock(
      draftPage: (path: string) => Promise<Response>,
      defaults = () => Promise.resolve(createSeasonDefaultsResponse())
    ) {
      return vi.fn((path: string, init?: RequestInit) => {
        if (path === "/api/v1/auth/me") {
          return Promise.resolve(verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]));
        }
        if (path === "/api/v1/seasons/defaults/create") {
          return defaults();
        }
        if (path.startsWith("/api/v1/seasons/drafts")) {
          return draftPage(path);
        }
        if (path.startsWith("/api/v1/cards/sets/search")) {
          return Promise.resolve(setSearchResponse());
        }
        if (init?.method === "POST" || init?.method === "PUT") {
          return Promise.resolve(seasonEnvelope({ selected_set: null, ...JSON.parse(String(init.body)) }));
        }
        if (init?.method === "DELETE") {
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return Promise.resolve(jsonResponse({ detail: "Not found" }, { status: 404 }));
      });
    }

    function writes(fetchMock: ReturnType<typeof createPageFetchMock>): string[] {
      return fetchMock.mock.calls
        .filter(([, init]) => init?.method && init.method !== "GET")
        .map(([path, init]) => `${init?.method} ${path}`);
    }

    function field(label: string): HTMLInputElement {
      return screen.getByLabelText(label) as HTMLInputElement;
    }

    function setField(label: string, value: string) {
      fireEvent.change(field(label), { target: { value } });
    }

    async function saveDraft() {
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      await fireConfirmStep("Save draft");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    }

    async function loadDraft(id: string) {
      await waitFor(() => expect(field("Saved drafts").disabled).toBe(false));
      setField("Saved drafts", id);
      fireEvent.click(screen.getByRole("button", { name: "Load" }));
      await fireConfirmStep("Load draft");
    }

    async function openNewForm(fetchMock: ReturnType<typeof createPageFetchMock>) {
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      renderAt("/commissioner/create-season");
      await waitFor(() => expect(field("Season start date").value).toBe("2026-09-26"));
    }

    it("keeps a saved draft open, so the next Save draft updates it and leaving doesn't warn", async () => {
      const fetchMock = createPageFetchMock(() => Promise.resolve(draftListResponse()));
      await openNewForm(fetchMock);
      expect(screen.getByText("New season draft")).toBeTruthy();

      setField("Season name", " Friday Sealed ");
      setField("Regular season end date", "2026-12-05");
      await saveDraft();

      expect(await screen.findByText("Draft saved.")).toBeTruthy();
      // What the server returned: the name without its spaces.
      expect(field("Season name").value).toBe("Friday Sealed");
      expect(field("Regular season end date").value).toBe("2026-12-05");
      expect(screen.getByText("Editing a saved draft. Save draft keeps it open.")).toBeTruthy();
      expect(screen.getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
      expect(field("Saved drafts").value).toBe("");
      expect(within(field("Saved drafts")).getAllByRole("option").map((option) => option.textContent)).toEqual([
        "---",
        "Friday Sealed"
      ]);

      setField("Season packs", "14");
      await saveDraft();
      expect(field("Season packs").value).toBe("14");
      expect(writes(fetchMock)).toEqual(["POST /api/v1/seasons", "PUT /api/v1/seasons/season-1/settings"]);

      fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
      await fireConfirmStep("Clear draft");
      expect(field("Season name").value).toBe("");
      expect(screen.getByText("New season draft")).toBeTruthy();

      await loadDraft("season-1");
      setField("Season packs", "13");
      expect(leaveWarns()).toBe(true);
      await saveDraft();
      await waitFor(() => expect(leaveWarns()).toBe(false));
      fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
      expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
      await waitFor(() => expect(screen.queryByLabelText("Season name")).toBeNull());
    });

    // #946: the first Save draft creates the season. When its answer is lost the season was still saved, and the retry
    // creates it again, which the server refuses: the name is taken, by that season.
    it("finds the draft a first Save draft saved when its answer was lost (#946)", async () => {
      const stored: Record<string, unknown>[] = [];
      const page = createPageFetchMock(() => Promise.resolve(draftListResponse(stored)));
      const fetchMock = vi.fn((path: string, init?: RequestInit) => {
        if (path !== "/api/v1/seasons" || init?.method !== "POST") {
          return page(path, init);
        }
        const sent = JSON.parse(String(init.body)) as Record<string, unknown>;
        if (stored.some((draft) => draft.name === sent.name)) {
          return Promise.resolve(
            jsonResponse(
              {
                error: {
                  code: "season_name_not_unique",
                  message: "Season name must be unique across all seasons and drafts."
                }
              },
              { status: 422 }
            )
          );
        }
        stored.push(seasonDetail({ selected_set: null, ...sent }));
        return Promise.resolve(seasonEnvelope({ selected_set: null, ...sent }));
      });
      await openNewForm(fetchMock);
      setField("Season name", "Friday Sealed");
      setField("Regular season end date", "2026-12-05");
      // Only the first create is held: the retry reaches the server and its answer lands.
      const lost = holdAnswers((url, init) => url === "/api/v1/seasons" && init?.method === "POST" && lost.length === 0);

      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      await fireConfirmStep("Save draft");
      await waitFor(() => expect(lost).toHaveLength(1));
      await lost[0].lose();
      expect(stored.map((draft) => draft.name)).toEqual(["Friday Sealed"]);
      expect(await within(await findStepDialog("Save draft")).findByRole("alert")).toBeTruthy();

      await fireConfirmStep("Save draft");
      // The retry settles: its step closes, or it says why the retry failed.
      await waitFor(() => expect(screen.queryByRole("dialog")?.getAttribute("aria-busy") ?? null).toBeNull());
      await knownFailure(
        "#946",
        async () => {
          const refusal = screen.queryByRole("dialog")?.querySelector('[role="alert"]')?.textContent ?? null;
          expect(refusal, `the retry was refused: ${refusal}`).toBeNull();
          expect(await screen.findByText("Draft saved.")).toBeTruthy();
          expect(screen.getByText("Editing a saved draft. Save draft keeps it open.")).toBeTruthy();
          expect(stored.map((draft) => draft.name)).toEqual(["Friday Sealed"]);
          expect(
            within(field("Saved drafts")).getAllByRole("option").map((option) => option.textContent)
          ).toEqual(["---", "Friday Sealed"]);
        },
        /Season name must be unique across all seasons and drafts\./
      );
    });

    it("keeps a playoff start date set by hand through a save, until a draft is loaded", async () => {
      await openNewForm(createPageFetchMock(() => Promise.resolve(draftListResponse())));
      setField("Season name", "Friday Sealed");
      setField("Regular season end date", "2026-12-05");
      await saveDraft();
      // Filled in by the form, so it still follows the season's end.
      setField("Regular season end date", "2026-12-08");
      expect(field("Playoff start date").value).toBe("2026-12-09");

      setField("Playoff start date", "2026-12-12");
      await saveDraft();
      expect(field("Playoff start date").value).toBe("2026-12-12");
      setField("Regular season end date", "2026-12-10");
      expect(field("Playoff start date").value).toBe("2026-12-12");

      await loadDraft("season-1");
      setField("Regular season end date", "2026-12-15");
      expect(field("Playoff start date").value).toBe("2026-12-16");
    });

    it.each([
      {
        blanked: "Season start date",
        label: "Regular season end date",
        message: "Season end date must be on or after season start date.",
        row: "The season ends on or after its start date.",
        valid: "2026-08-29",
        wrong: "2026-06-05"
      },
      {
        blanked: "Regular season end date",
        label: "Playoff start date",
        message: "Playoff start date must be after regular season end date.",
        row: "Playoffs start after the regular season ends.",
        valid: "2026-09-05",
        wrong: "2026-08-29"
      },
      {
        blanked: "Playoff start date",
        label: "Playoff end date",
        message: "Playoff end date must be on or after playoff start date.",
        row: "Playoffs end on or after their start date.",
        valid: "2026-09-12",
        wrong: "2026-09-04"
      }
    ])("shows a wrong $label next to it and refuses Save draft with focus there", async (rule) => {
      const fetchMock = createPageFetchMock(() => Promise.resolve(draftListResponse([seasonDetail()])));
      await openNewForm(fetchMock);
      await loadDraft("season-1");
      const checklist = screen.getByRole("region", { name: "Before you can publish" });
      const saveAndPublish = screen.getByRole("button", { name: "Save and publish" }) as HTMLButtonElement;
      expect(saveAndPublish.disabled).toBe(false);
      expect(field(rule.label).getAttribute("aria-invalid")).toBeNull();

      setField(rule.label, rule.wrong);
      expect(field(rule.label).getAttribute("aria-invalid")).toBe("true");
      expect(describedByText(field(rule.label))).toContain(rule.message);
      expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);
      expect(saveAndPublish.disabled).toBe(true);
      expect(within(checklist).getByText("1 left")).toBeTruthy();
      expect(publishChecklistRows(checklist)).toContain(`Needed: ${rule.row}`);
      fireEvent.click(within(checklist).getByRole("button", { name: `Go to ${rule.label}` }));
      expect(document.activeElement).toBe(field(rule.label));

      const saveDraftButton = screen.getByRole("button", { name: "Save draft" });
      saveDraftButton.focus();
      fireEvent.click(saveDraftButton);
      expect(document.activeElement).toBe(field(rule.label));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.querySelector(".psl-match-inline")).toBeNull();
      expect(writes(fetchMock)).toEqual([]);

      setField(rule.label, rule.valid);
      expect(screen.queryByText(rule.message)).toBeNull();
      expect(field(rule.label).getAttribute("aria-invalid")).toBeNull();
      expect(publishChecklistRows(checklist)).not.toContain(`Needed: ${rule.row}`);

      // With one date of the pair blank there is nothing to compare.
      setField(rule.label, rule.wrong);
      setField(rule.blanked, "");
      expect(screen.queryByText(rule.message)).toBeNull();
      setField(rule.label, rule.valid);
      await saveDraft();
      expect(writes(fetchMock)).toEqual(["PUT /api/v1/seasons/season-1/settings"]);
    });

    it("colors field errors with the danger text token, which reads on both themes", () => {
      expect(cssRuleBody(".help.is-danger,\n.has-text-danger")).toContain("color: var(--danger-text) !important;");
    });

    it("moves to the first wrong date on the page, after the other checks' message at the top", async () => {
      const fetchMock = createPageFetchMock(() => Promise.resolve(draftListResponse([seasonDetail()])));
      await openNewForm(fetchMock);
      await loadDraft("season-1");
      setField("Playoff end date", "2026-06-01");
      setField("Playoff start date", "2026-06-02");
      setField("Regular season end date", "2026-06-03");
      setField("Season packs", "3");
      expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(3);

      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      expect(document.querySelector(".psl-match-inline")?.textContent).toBe("Initial pack count cannot exceed season packs.");

      setField("Season packs", "15");
      // An open set menu would cover the date, so it closes first, as for the checklist's Go (#688).
      const primarySetPicker = screen.getByLabelText("Primary deck set");
      fireEvent.click(primarySetPicker);
      await screen.findByRole("button", { name: "Expand Foundations sets" });
      fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      expect(primarySetPicker.getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement).toBe(field("Regular season end date"));
      expect(document.querySelector(".psl-match-inline")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(writes(fetchMock)).toEqual([]);
    });

    it("lists every draft once all pages are in", async () => {
      const lastPage = deferredResponse();
      const page = (items: Record<string, unknown>[], hasMore: boolean) =>
        jsonResponse({ items, pagination: { limit: 100, offset: 0, has_more: hasMore } });
      const firstDrafts = Array.from({ length: 100 }, (_, index) =>
        seasonDetail({ id: `season-${index + 1}`, name: `Draft ${index + 1}` })
      );
      await openNewForm(
        createPageFetchMock((path) =>
          path.endsWith("offset=0") ? Promise.resolve(page(firstDrafts, true)) : lastPage.promise
        )
      );
      expect(field("Saved drafts").disabled).toBe(true);
      expect(within(field("Saved drafts")).getAllByRole("option").map((option) => option.textContent)).toEqual([
        "Loading drafts"
      ]);

      await answerLate(lastPage.answer, page([seasonDetail({ id: "season-101", name: "Draft 101" })], false));
      expect(within(field("Saved drafts")).getAllByRole("option")).toHaveLength(102);
      await loadDraft("season-101");
      expect(field("Season name").value).toBe("Draft 101");
    });

    it("says the drafts could not be loaded when a later page fails", async () => {
      await openNewForm(
        createPageFetchMock((path) =>
          Promise.resolve(
            path.endsWith("offset=0")
              ? jsonResponse({ items: [seasonDetail()], pagination: { limit: 100, offset: 0, has_more: true } })
              : jsonResponse({ detail: "Server error" }, { status: 500 })
          )
        )
      );
      expect(await screen.findByText("The saved drafts couldn't be loaded.")).toBeTruthy();
      expect(field("Saved drafts").disabled).toBe(true);
    });

    it("keeps a draft saved while the list was still loading", async () => {
      const list = deferredResponse();
      await openNewForm(createPageFetchMock(() => list.promise));
      setField("Season name", "Friday Sealed");
      await saveDraft();

      await answerLate(
        list.answer,
        draftListResponse([seasonDetail({ id: "season-2", name: "Sunday Sealed" })])
      );
      expect(within(field("Saved drafts")).getAllByRole("option").map((option) => option.textContent)).toEqual([
        "---",
        "Friday Sealed",
        "Sunday Sealed"
      ]);
      // Still the open draft, with nothing unsaved.
      fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
      await waitFor(() => expect(screen.queryByLabelText("Season name")).toBeNull());
    });

    describe("before the defaults are in (#869)", () => {
      function button(name: string): HTMLButtonElement {
        return screen.getByRole("button", { name }) as HTMLButtonElement;
      }

      function savedSettings(fetchMock: ReturnType<typeof createPageFetchMock>): unknown {
        const save = fetchMock.mock.calls.find(([, init]) => init?.method === "POST" || init?.method === "PUT");
        return JSON.parse(String(save?.[1]?.body));
      }

      // The defaults stay unanswered until the test answers them.
      async function openFormWithoutDefaults(drafts: Record<string, unknown>[] = []) {
        const defaults = deferredResponse();
        const fetchMock = createPageFetchMock(
          () => Promise.resolve(draftListResponse(drafts)),
          () => defaults.promise
        );
        globalThis.fetch = fetchMock as unknown as typeof fetch;
        renderAt("/commissioner/create-season");
        await screen.findByLabelText("Season name");
        return {
          answerDefaults: (response = createSeasonDefaultsResponse()) => answerLate(defaults.answer, response),
          fetchMock
        };
      }

      it("keeps Save draft off, then saves the start date the form shows", async () => {
        const { answerDefaults, fetchMock } = await openFormWithoutDefaults();
        setField("Season name", "Friday Sealed");
        fireEvent.click(button("Save draft"));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(button("Save draft").disabled).toBe(true);

        await answerDefaults();
        expect(field("Season start date").value).toBe("2026-09-26");
        await saveDraft();
        expect(savedSettings(fetchMock)).toMatchObject({
          season_start_date: "2026-09-26",
          week_start_day: "saturday"
        });
      });

      it("keeps Save and publish off for a complete form, and keeps the start date set in it", async () => {
        const { answerDefaults } = await openFormWithoutDefaults();
        setField("Season name", "Friday Sealed");
        fireEvent.click(screen.getByLabelText("Primary deck set"));
        fireEvent.click(await screen.findByLabelText("Aetherdrift (DFT)"));
        setField("Season start date", "2026-10-03");
        setField("Regular season end date", "2026-12-05");
        setField("Playoff end date", "2026-12-19");
        expect(button("Save and publish").disabled).toBe(true);

        await answerDefaults();
        expect(field("Season start date").value).toBe("2026-10-03");
        expect(button("Save and publish").disabled).toBe(false);
      });

      it("keeps a week start day picked early, and saves without a start date cleared on purpose", async () => {
        const { answerDefaults, fetchMock } = await openFormWithoutDefaults();
        setField("Season name", "Friday Sealed");
        setField("Week starts on", "sunday");

        await answerDefaults();
        expect(field("Week starts on").value).toBe("sunday");
        expect(field("Season start date").value).toBe("2026-09-26");

        setField("Season start date", "");
        await saveDraft();
        expect(savedSettings(fetchMock)).toMatchObject({ season_start_date: null, week_start_day: "sunday" });
      });

      it("leaves a start date set and cleared early blank, until Clear draft starts the form over", async () => {
        const { answerDefaults } = await openFormWithoutDefaults();
        setField("Season start date", "2026-10-03");
        setField("Season start date", "");

        await answerDefaults(createSeasonDefaultsResponse({ season_start_date: "2026-09-27", week_start_day: "sunday" }));
        expect(field("Season start date").value).toBe("");
        expect(field("Week starts on").value).toBe("sunday");

        fireEvent.click(button("Clear draft"));
        await fireConfirmStep("Clear draft");
        expect(field("Season start date").value).toBe("2026-09-27");
      });

      it("fills in the defaults after an early edit is cleared with Clear draft", async () => {
        const { answerDefaults } = await openFormWithoutDefaults();
        setField("Season start date", "2026-10-04");
        setField("Week starts on", "sunday");
        fireEvent.click(button("Clear draft"));
        await fireConfirmStep("Clear draft");
        expect(button("Save draft").disabled).toBe(true);

        await answerDefaults();
        expect(field("Season start date").value).toBe("2026-09-26");
        expect(field("Week starts on").value).toBe("saturday");
      });

      it.each([
        { confirmStep: "Clear draft", drafts: [], opener: "Clear draft" },
        { confirmStep: "Delete draft", drafts: [seasonDetail()], opener: "Delete" }
      ])("starts over with defaults that arrive while $confirmStep asks to confirm", async (reset) => {
        const { answerDefaults, fetchMock } = await openFormWithoutDefaults(reset.drafts);
        if (reset.drafts.length > 0) {
          await loadDraft("season-1");
          setField("Saved drafts", "season-1");
        }
        fireEvent.click(button(reset.opener));
        // Sunday defaults, so a week start day left at the form's own Saturday shows.
        await answerDefaults(createSeasonDefaultsResponse({ season_start_date: "2026-09-27", week_start_day: "sunday" }));
        await fireConfirmStep(reset.confirmStep);
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        expect(screen.getByText("New season draft")).toBeTruthy();
        expect(field("Season start date").value).toBe("2026-09-27");
        expect(field("Week starts on").value).toBe("sunday");
        expect(leaveWarns()).toBe(false);
        setField("Season name", "Friday Sealed");
        await saveDraft();
        expect(savedSettings(fetchMock)).toMatchObject({ season_start_date: "2026-09-27", week_start_day: "sunday" });
      });

      it("saves what the form shows when the defaults can't be loaded", async () => {
        const { answerDefaults, fetchMock } = await openFormWithoutDefaults();
        setField("Season name", "Friday Sealed");
        await answerDefaults(jsonResponse({ detail: "Server error" }, { status: 500 }));

        expect(field("Season start date").value).toBe("");
        await saveDraft();
        expect(savedSettings(fetchMock)).toMatchObject({ season_start_date: null, week_start_day: "saturday" });
      });

      it("doesn't hold back a loaded draft, which keeps its own dates", async () => {
        const { answerDefaults, fetchMock } = await openFormWithoutDefaults([
          seasonDetail({ season_start_date: "2026-06-07", week_start_day: "sunday" })
        ]);
        await loadDraft("season-1");
        expect(button("Save and publish").disabled).toBe(false);
        await saveDraft();
        expect(writes(fetchMock)).toEqual(["PUT /api/v1/seasons/season-1/settings"]);

        await answerDefaults();
        expect(field("Season start date").value).toBe("2026-06-07");
        expect(field("Week starts on").value).toBe("sunday");
      });
    });
  });
});

describe("Commissioner season rules", () => {
  const oldRules = "# Old rules\n\n- Bring sleeves";
  const savedRules = {
    rules_text: oldRules,
    rules_updated_at: "2026-11-30T18:00:00Z",
    rules_updated_by_name: "Commissioner",
    // The newest version below (#969).
    rules_version: "version-2"
  };

  type ExtraRoute = (
    method: string,
    path: string,
    body: unknown
  ) => Response | Promise<Response> | undefined;

  function rulesVersion(id: string, createdAt: string, createdByName: string, rulesText?: string) {
    return {
      id,
      created_at: createdAt,
      created_by_name: createdByName,
      ...(rulesText === undefined ? {} : { rules_text: rulesText })
    };
  }

  // Thursday Sealed (season-2) is the season whose rules the tests copy.
  const copySourceRoutes: ExtraRoute = (_method, path) => {
    if (path.startsWith("/api/v1/seasons/rules/copy-sources")) {
      return jsonResponse({
        items: [{ id: "season-2", name: "Thursday Sealed", updated_at: "2026-10-01T12:00:00Z" }]
      });
    }
    if (path === "/api/v1/seasons/season-2/rules/versions") {
      return jsonResponse({ items: [rulesVersion("version-9", "2026-10-01T12:00:00Z", "Commissioner")] });
    }
    if (path === "/api/v1/seasons/season-2/rules/versions/version-9") {
      return jsonResponse(rulesVersion("version-9", "2026-10-01T12:00:00Z", "Commissioner", "# Thursday rules"));
    }
    return undefined;
  };

  // Answers the Rules section's own loads; `extra` answers anything else a test needs first.
  function rulesFetchMock(season: Record<string, unknown> = {}, extra: ExtraRoute = () => undefined) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const answer = extra(method, path, body);
      if (answer) {
        return answer;
      }
      if (path === "/api/v1/auth/me") {
        return verifiedUserResponse(["season_settings.write"]);
      }
      if (path === "/api/v1/seasons/season-1" && method === "GET") {
        return seasonEnvelope({ lifecycle_phase: "regular_season", status: "active", ...savedRules, ...season });
      }
      if (path === "/api/v1/seasons/season-1/rules/versions") {
        return jsonResponse({
          items: [
            rulesVersion("version-2", "2026-11-30T18:00:00Z", "Commissioner"),
            rulesVersion("version-1", "2026-11-20T15:30:00Z", "Admin Helper")
          ]
        });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
  }

  function rulesWrites(fetchMock: ReturnType<typeof rulesFetchMock>) {
    return fetchMock.mock.calls.filter(([path, init]) => init?.method === "PUT" && String(path).endsWith("/rules"));
  }

  // Holds the copied rules text's response until the test releases it.
  function heldCopyRoute() {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    const route: ExtraRoute = (method, path, body) => {
      const answer = copySourceRoutes(method, path, body);
      return answer && path === "/api/v1/seasons/season-2/rules/versions/version-9"
        ? held.then(() => answer)
        : answer;
    };
    return { release: () => release(), route };
  }

  // A response the test sends when it calls release().
  function heldResponse(response: () => Response) {
    let release!: () => void;
    const promise = new Promise<Response>((resolve) => {
      release = () => resolve(response());
    });
    return { promise, release };
  }

  // Lets the released responses reach the page.
  async function settle() {
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  }

  async function expectReadOnlyUntilCopied(
    user: ReturnType<typeof userEvent.setup>,
    editor: HTMLTextAreaElement,
    release: () => void
  ) {
    const textBefore = editor.value;
    await waitFor(() => expect(editor.readOnly).toBe(true));
    await user.type(editor, " typed while loading");
    expect(editor.value).toBe(textBefore);
    expect((screen.getByRole("button", { name: "Copy rules from" }) as HTMLButtonElement).disabled).toBe(true);

    release();

    await waitFor(() => expect(editor.value).toBe("# Thursday rules"));
    expect(editor.readOnly).toBe(false);
  }

  // A rules version window's side of the channel (#755): it asks the page that opened it and hears its replies.
  function versionWindowChannel() {
    const channel = new BroadcastChannel("psl");
    const replies = vi.fn();
    channel.onmessage = (event: MessageEvent) => replies(event.data);
    onTestFinished(() => channel.close());
    let asked = 0;
    function post(message: Record<string, unknown>) {
      channel.postMessage({ from: "version-window", pageId: PAGE_ID, seasonId: "season-1", ...message });
    }
    async function ask(message: Record<string, unknown>): Promise<Record<string, unknown> & { draftId?: string }> {
      asked += 1;
      const requestId = `window-request-${asked}`;
      post({ ...message, requestId });
      await waitFor(() =>
        expect(replies).toHaveBeenCalledWith(expect.objectContaining({ requestId, type: "opener-reply" }))
      );
      return replies.mock.calls.map(([reply]) => reply).find((reply) => reply.requestId === requestId);
    }
    return { ask, post, replies };
  }

  async function openRulesEditor() {
    renderAt("/commissioner/seasons/season-1/rules");
    const editor = (await screen.findByLabelText("Rules text")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toBe(oldRules));
    return editor;
  }

  it("opens the Rules section from the Commissioner dashboard", async () => {
    globalThis.fetch = rulesFetchMock({}, (_method, path) => {
      if (path === "/api/v1/seasons/commissioner/dashboard") {
        return commissionerDashboardResponse({
          focus: "current",
          season: seasonDetail({ lifecycle_phase: "regular_season", status: "active" }),
          current_week_label: "Week 3"
        });
      }
      if (path.startsWith("/api/v1/seasons/season-1/schedule")) {
        return scheduleEnvelope();
      }
      if (path.startsWith("/api/v1/seasons/season-1/standings")) {
        return standingsResponse();
      }
      return undefined;
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner");

    const editRules = await screen.findByRole("button", { name: "Edit rules" });
    await user.click(editRules);

    expect(await screen.findByRole("heading", { name: "Friday Sealed rules" })).toBeTruthy();
    expect(screen.queryByText("Message center")).toBeNull();
  });

  it("opens the Rules section from an upcoming season", async () => {
    globalThis.fetch = rulesFetchMock({}, (_method, path) => {
      if (path.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse();
      }
      // The invite search and schedule panels are not part of this test.
      return path === "/api/v1/seasons/season-1" || path.includes("/rules") || path.includes("/auth/")
        ? undefined
        : jsonResponse({ detail: "Not found" }, { status: 404 });
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/upcoming-seasons");

    await user.click(await screen.findByRole("button", { name: "Edit rules for Upcoming Season" }));

    expect(await screen.findByRole("heading", { name: "Friday Sealed rules" })).toBeTruthy();
  });

  it("edits, previews and saves the rules from the season's Rules section", async () => {
    let rulesSaves = 0;
    const fetchMock = rulesFetchMock({}, (method, path, body) => {
      if (method !== "PUT" || path !== "/api/v1/seasons/season-1/rules") {
        return undefined;
      }
      rulesSaves += 1;
      return rulesSaves === 1
        ? jsonResponse({ error: { code: "season_locked", message: "The rules are locked." } }, { status: 409 })
        : jsonResponse({
            rules_text: (body as { rules_text: string }).rules_text,
            rules_updated_at: "2026-12-01T17:00:00Z",
            rules_updated_by_name: "Commissioner",
            rules_version: `version-${rulesSaves + 1}`
          });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    expect(screen.getByRole("heading", { name: "Friday Sealed rules" })).toBeTruthy();
    expect(screen.getByText("Last updated Nov 30, 2026 by Commissioner")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save rules" }) as HTMLButtonElement).disabled).toBe(true);

    // Rules that start at "##" keep that heading an h3 in the preview, with the h4 look (#684).
    fireEvent.change(editor, { target: { value: "## Decks\n\n- Forty cards" } });
    const previewHeading = within(screen.getByRole("region", { name: "Rules preview" })).getByRole("heading", {
      level: 3,
      name: "Decks"
    });
    expect(previewHeading.className).toBe("psl-rules-subheading");
    expect(headingProblems()).toEqual([]);

    const newRules = "# New rules\n\nPlay **fair**.\n\n- No proxies";
    fireEvent.change(editor, { target: { value: newRules } });
    const preview = screen.getByRole("region", { name: "Rules preview" });
    expect(within(preview).getByRole("heading", { name: "New rules" })).toBeTruthy();
    expect(within(preview).getByText("fair").tagName).toBe("STRONG");
    expect(within(preview).getByRole("listitem").textContent).toBe("No proxies");

    // Unsaved rules warn before leaving; Stay keeps them (#361).
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to the season rules. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect(editor.value).toBe(newRules);

    await user.click(screen.getByRole("button", { name: "Save rules" }));
    // Saving confirms first; an error stays in the dialog.
    const dialog = await findStepDialog("Save rules");
    expect(within(dialog).getByText("Save the rules for Friday Sealed?")).toBeTruthy();
    expect(rulesWrites(fetchMock)).toHaveLength(0);
    await user.click(within(dialog).getByRole("button", { name: "Save rules" }));
    expect(await within(dialog).findByText("The rules are locked.")).toBeTruthy();
    expect(screen.queryByText("Rules saved.")).toBeNull();
    await user.click(within(dialog).getByRole("button", { name: "Save rules" }));

    // With the version it loaded (#969).
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/rules",
        expect.objectContaining({
          body: JSON.stringify({ rules_text: newRules, rules_version: "version-2" }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("Rules saved.")).toBeTruthy();
    expect(screen.getByText("Last updated Dec 1, 2026 by Commissioner")).toBeTruthy();
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([path]) => path === "/api/v1/seasons/season-1/rules/versions")
      ).toHaveLength(2);
    });

    // The next save sends the version this one answered.
    fireEvent.change(editor, { target: { value: "# Newer rules" } });
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");
    await waitFor(() => {
      expect(rulesWrites(fetchMock).at(-1)?.[1]?.body).toBe(
        JSON.stringify({ rules_text: "# Newer rules", rules_version: "version-3" })
      );
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Saved rules no longer warn.
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    await waitFor(() => expect(screen.queryByLabelText("Rules text")).toBeNull());
    expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
  });

  it("keeps typed rules, unsaved, and offers the saved ones when another device saved the rules first (#969)", async () => {
    // The rules as the server keeps them: a save from an older version is refused.
    let stored: Record<string, unknown> = savedRules;
    const fetchMock = rulesFetchMock({}, (method, path, body) => {
      if (method === "GET" && path === "/api/v1/seasons/season-1") {
        return seasonEnvelope({ lifecycle_phase: "regular_season", status: "active", ...stored });
      }
      if (method !== "PUT" || path !== "/api/v1/seasons/season-1/rules") {
        return undefined;
      }
      const sent = body as { rules_text: string; rules_version: string };
      if (sent.rules_version !== stored.rules_version) {
        return jsonResponse({ error: { code: "season_rules_stale", message: RULES_STALE } }, { status: 409 });
      }
      stored = {
        rules_text: sent.rules_text,
        rules_updated_at: "2026-12-02T09:00:00Z",
        rules_updated_by_name: "Commissioner",
        rules_version: "version-4"
      };
      return jsonResponse(stored);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    fireEvent.change(editor, { target: { value: "# Mine" } });
    // Another device's save lands after this page loaded the rules.
    stored = {
      rules_text: "# Remote rules",
      rules_updated_at: "2026-12-01T17:00:00Z",
      rules_updated_by_name: "Admin Helper",
      rules_version: "version-3"
    };
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");

    // The step closes on the page's message; the typed text stays, unsaved, over the reloaded rules.
    const notice = await screen.findByText(/These rules changed since you opened them/);
    expect(notice.textContent).toContain(`${RULES_STALE} Yours are still in the editor, not saved.`);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Rules saved.")).toBeNull();
    expect(editor.value).toBe("# Mine");
    expect(screen.getByText("Last updated Dec 1, 2026 by Admin Helper")).toBeTruthy();
    expect(stored.rules_text).toBe("# Remote rules");

    // Use the saved rules swaps them in, with nothing left to save.
    await user.click(within(notice).getByRole("button", { name: "Use the saved rules" }));
    expect(editor.value).toBe("# Remote rules");
    expect(screen.queryByText(/These rules changed since you opened them/)).toBeNull();
    expect((screen.getByRole("button", { name: "Save rules" }) as HTMLButtonElement).disabled).toBe(true);

    // The next save sends the reloaded version, and goes through.
    fireEvent.change(editor, { target: { value: "# Mine again" } });
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");
    expect(await screen.findByText("Rules saved.")).toBeTruthy();
    expect(rulesWrites(fetchMock).map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ rules_text: "# Mine", rules_version: "version-2" }),
      JSON.stringify({ rules_text: "# Mine again", rules_version: "version-3" })
    ]);
    expect(stored.rules_text).toBe("# Mine again");
  });

  it("says the rules match the saved copy when another device saved the same text first (#969)", async () => {
    // Two tabs cleared the same rules; this one saves second, from the version both loaded.
    let stored: Record<string, unknown> = savedRules;
    const fetchMock = rulesFetchMock({}, (method, path, body) => {
      if (method === "GET" && path === "/api/v1/seasons/season-1") {
        return seasonEnvelope({ lifecycle_phase: "regular_season", status: "active", ...stored });
      }
      if (method !== "PUT" || path !== "/api/v1/seasons/season-1/rules") {
        return undefined;
      }
      const sent = body as { rules_text: string; rules_version: string };
      if (sent.rules_version !== stored.rules_version) {
        return jsonResponse({ error: { code: "season_rules_stale", message: RULES_STALE } }, { status: 409 });
      }
      stored = { ...stored, rules_text: sent.rules_text, rules_version: "version-4" };
      return jsonResponse(stored);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    fireEvent.change(editor, { target: { value: "" } });
    stored = {
      rules_text: "",
      rules_updated_at: "2026-12-01T17:00:00Z",
      rules_updated_by_name: "Admin Helper",
      rules_version: "version-3"
    };
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");

    // The editor already holds the saved rules: no "not saved", no swap, and Save has nothing to send.
    expect(await screen.findByText(RULES_MATCH)).toBeTruthy();
    expect(screen.queryByText(/not saved/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use the saved rules" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editor.value).toBe("");
    expect(screen.getByText("Last updated Dec 1, 2026 by Admin Helper")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Save rules" }) as HTMLButtonElement).disabled).toBe(true);
    expect(rulesWrites(fetchMock)).toHaveLength(1);

    // An edit after that is unsaved again, so the match goes, and its save sends the reloaded version.
    fireEvent.change(editor, { target: { value: "# Mine" } });
    expect(screen.queryByText(RULES_MATCH)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");
    expect(await screen.findByText("Rules saved.")).toBeTruthy();
    expect(rulesWrites(fetchMock).map(([, init]) => init?.body)).toEqual([
      JSON.stringify({ rules_text: "", rules_version: "version-2" }),
      JSON.stringify({ rules_text: "# Mine", rules_version: "version-3" })
    ]);
  });

  it("lists the saved versions, opens one read-only and restores it into the editor", async () => {
    const fetchMock = rulesFetchMock({}, (_method, path) =>
      path === "/api/v1/seasons/season-1/rules/versions/version-1"
        ? jsonResponse(
            rulesVersion("version-1", "2026-11-20T15:30:00Z", "Admin Helper", "# First rules\n\n- **Forty** cards")
          )
        : undefined
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    const history = screen.getByRole("region", { name: "Version history" });
    const versions = await within(history).findAllByRole("listitem");
    expect(versions.map((version) => version.firstElementChild?.textContent)).toEqual([
      expect.stringMatching(/^Nov 30, 2026, 1:00\sPM ESTby Commissioner$/),
      expect.stringMatching(/^Nov 20, 2026, 10:30\sAM ESTby Admin Helper$/)
    ]);

    await user.click(within(versions[1]).getByRole("button", { name: "View" }));

    const dialog = await screen.findByRole("dialog", { name: /^Version from Nov 20, 2026, 10:30\sAM EST$/ });
    expect(within(dialog).getByRole("heading", { name: "First rules" })).toBeTruthy();
    expect(within(dialog).getByText("Forty").tagName).toBe("STRONG");
    expect(within(dialog).queryByRole("textbox")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Restore" }));

    // Restore replaces the editor's text, so it asks first; Cancel keeps the editor and the version open (#361).
    const restoreStep = await screen.findByRole("dialog", { name: "Restore rules version" });
    expect(
      within(restoreStep).getByText(
        /^Replace the current rules text with the version from Nov 20, 2026, 10:30\sAM EST\? Save rules to keep it\.$/
      )
    ).toBeTruthy();
    expect(within(restoreStep).getByRole("button", { name: "Restore" }).className).toContain("is-primary");
    await user.click(within(restoreStep).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Restore rules version" })).toBeNull();
    expect(screen.getByRole("dialog", { name: /^Version from / })).toBe(dialog);
    expect(editor.value).not.toBe("# First rules\n\n- **Forty** cards");

    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    await confirmStep(user, "Restore");

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editor.value).toBe("# First rules\n\n- **Forty** cards");
    expect(
      (await screen.findByText("Rules version restored. Save rules to keep this.")).closest(".psl-toast-notification-success")
    ).toBeTruthy();
    expect(rulesWrites(fetchMock)).toHaveLength(0);
  });

  it("asks with a danger button before a restore replaces unsaved rules", async () => {
    globalThis.fetch = rulesFetchMock({}, (_method, path) =>
      path === "/api/v1/seasons/season-1/rules/versions/version-1"
        ? jsonResponse(rulesVersion("version-1", "2026-11-20T15:30:00Z", "Admin Helper", "# First rules"))
        : undefined
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    await user.type(editor, " edited");
    const history = screen.getByRole("region", { name: "Version history" });
    await user.click(within((await within(history).findAllByRole("listitem"))[1]).getByRole("button", { name: "View" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Restore" }));

    const restoreStep = await screen.findByRole("dialog", { name: "Restore rules version" });
    expect(within(restoreStep).getByRole("button", { name: "Restore" }).className).toContain("is-danger");
  });

  it("opens a saved version in its own window, whose Restore fills this page's editor", async () => {
    const fetchMock = rulesFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const opened = { focus: vi.fn() } as unknown as Window;
    vi.mocked(window.open).mockReturnValue(opened);
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    const history = screen.getByRole("region", { name: "Version history" });
    const versions = await within(history).findAllByRole("listitem");
    await user.click(within(versions[1]).getByRole("button", { name: "View" }));

    expect(window.open).toHaveBeenCalledWith(
      `/window/seasons/season-1/rules/versions/version-1?opener=${PAGE_ID}`,
      // Its own window, so the season rules never replace a version waiting to be restored (#755).
      "psl-rules-version",
      "popup,width=760,height=850"
    );
    expect(opened.focus).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();

    // The window's Restore, from another page: it asks about the editor first, and its restore names that answer
    // (#755). Only the page that opened it, for its season, takes the text.
    const versionWindow = versionWindowChannel();
    const clean = await versionWindow.ask({ type: "rules-editor-query" });
    expect(clean).toEqual(expect.objectContaining({ dirty: false, draftId: expect.any(String) }));
    versionWindow.post({ draftId: clean.draftId, pageId: "another-page", rulesText: "# Not this page", type: "rules-version-restore" });
    const restored = await versionWindow.ask({ draftId: clean.draftId, rulesText: "# First rules", type: "rules-version-restore" });
    expect(restored.refused).toBeUndefined();
    expect(editor.value).toBe("# First rules");
    // The window confirmed the restore and closes, so this page says it worked (#361).
    expect(await screen.findByText("Rules version restored. Save rules to keep this.")).toBeTruthy();

    // The restored text is not saved yet, so the editor has unsaved edits now; another season's window hears nothing.
    const dirty = await versionWindow.ask({ type: "rules-editor-query" });
    expect(dirty).toEqual(expect.objectContaining({ dirty: true, draftId: expect.any(String) }));
    versionWindow.post({ requestId: "ask-other-season", seasonId: "season-2", type: "rules-editor-query" });
    const second = await versionWindow.ask({ draftId: dirty.draftId, rulesText: "# Second rules", type: "rules-version-restore" });
    expect(second.refused).toBeUndefined();
    expect(editor.value).toBe("# Second rules");
    expect(versionWindow.replies).not.toHaveBeenCalledWith(expect.objectContaining({ requestId: "ask-other-season" }));
    expect(rulesWrites(fetchMock)).toHaveLength(0);
  });

  // A version window's Restore is bound to the editor it asked about (#755): typing after the window asked, or a
  // restore already taken, refuses the restore and keeps the draft, until the window asks again.
  it("refuses a window's Restore once the editor changed after the window asked, and takes a fresh one", async () => {
    const fetchMock = rulesFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const editor = await openRulesEditor();
    const versionWindow = versionWindowChannel();

    const clean = await versionWindow.ask({ type: "rules-editor-query" });
    expect(clean.dirty).toBe(false);
    // Meanwhile the commissioner types in this page.
    await user.type(editor, " typed after the window asked");
    const stale = await versionWindow.ask({ draftId: clean.draftId, rulesText: "# First rules", type: "rules-version-restore" });

    expect(stale.refused).toBe(true);
    expect(editor.value).toBe(`${oldRules} typed after the window asked`);
    expect(screen.queryByText("Rules version restored. Save rules to keep this.")).toBeNull();

    // The window asks again: the editor has unsaved edits now, and that answer's restore goes through, once.
    const fresh = await versionWindow.ask({ type: "rules-editor-query" });
    expect(fresh.dirty).toBe(true);
    expect(fresh.draftId).not.toBe(clean.draftId);
    const taken = await versionWindow.ask({ draftId: fresh.draftId, rulesText: "# First rules", type: "rules-version-restore" });
    expect(taken.refused).toBeUndefined();
    expect(editor.value).toBe("# First rules");
    const again = await versionWindow.ask({ draftId: fresh.draftId, rulesText: "# Other rules", type: "rules-version-restore" });
    expect(again.refused).toBe(true);
    expect(editor.value).toBe("# First rules");
    expect(rulesWrites(fetchMock)).toHaveLength(0);
  });

  // The Rules section's loads, and a save that stores what it is sent.
  function savingRulesFetchMock() {
    return rulesFetchMock({}, (method, path, body) =>
      method === "PUT" && path === "/api/v1/seasons/season-1/rules"
        ? jsonResponse({
            rules_text: (body as { rules_text: string }).rules_text,
            rules_updated_at: "2026-12-01T17:00:00Z",
            rules_updated_by_name: "Commissioner"
          })
        : undefined
    );
  }

  async function saveRulesText(user: ReturnType<typeof userEvent.setup>, editor: HTMLTextAreaElement, rulesText: string) {
    fireEvent.change(editor, { target: { value: rulesText } });
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");
    await waitFor(() => expect((screen.getByRole("button", { name: "Save rules" }) as HTMLButtonElement).disabled).toBe(true));
  }

  // The window's answer names the editor's text and whether it was saved (#755): the same text, unsaved after a save
  // in this page, is an unsaved draft the window never warned about, so its restore is refused and it asks again.
  it("refuses a window's Restore when the same text became unsaved after a save in this page", async () => {
    const fetchMock = savingRulesFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const editor = await openRulesEditor();
    const versionWindow = versionWindowChannel();

    const clean = await versionWindow.ask({ type: "rules-editor-query" });
    expect(clean.dirty).toBe(false);
    // Meanwhile the commissioner saves other rules, then puts the old text back without saving it.
    fireEvent.change(editor, { target: { value: "# New rules" } });
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");
    expect(await screen.findByText("Rules saved.")).toBeTruthy();
    fireEvent.change(editor, { target: { value: oldRules } });
    const stale = await versionWindow.ask({ draftId: clean.draftId, rulesText: "# First rules", type: "rules-version-restore" });

    expect(stale.refused).toBe(true);
    expect(editor.value).toBe(oldRules);
    expect(screen.queryByText("Rules version restored. Save rules to keep this.")).toBeNull();

    // Asked again, the window hears of the unsaved edits, and that answer's restore goes through.
    const fresh = await versionWindow.ask({ type: "rules-editor-query" });
    expect(fresh.dirty).toBe(true);
    const taken = await versionWindow.ask({ draftId: fresh.draftId, rulesText: "# First rules", type: "rules-version-restore" });
    expect(taken.refused).toBeUndefined();
    expect(editor.value).toBe("# First rules");
    expect(rulesWrites(fetchMock)).toHaveLength(1);
  });

  // A save alone ends every answer the windows had (#755): unsaved B, then C saved, then B typed again has the same text
  // and the same unsaved state the window was told about, but over other saved rules, so the window asks again.
  it("refuses a window's Restore asked before a save, even when the editor holds the same unsaved text again", async () => {
    const fetchMock = savingRulesFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const editor = await openRulesEditor();
    const versionWindow = versionWindowChannel();

    fireEvent.change(editor, { target: { value: "# Draft B" } });
    const dirtyB = await versionWindow.ask({ type: "rules-editor-query" });
    expect(dirtyB.dirty).toBe(true);
    await saveRulesText(user, editor, "# Saved C");
    fireEvent.change(editor, { target: { value: "# Draft B" } });
    const stale = await versionWindow.ask({ draftId: dirtyB.draftId, rulesText: "# First rules", type: "rules-version-restore" });

    expect(stale.refused).toBe(true);
    expect(editor.value).toBe("# Draft B");
    expect(screen.queryByText("Rules version restored. Save rules to keep this.")).toBeNull();
    expect(rulesWrites(fetchMock)).toHaveLength(1);
  });

  // A Rules section mounted again on the same page (PAGE_ID survives navigation) takes a window's Restore only once
  // its rules are loaded and editable (#755).
  it("refuses a window's Restore until the rules have loaded, then keeps exactly one restore", async () => {
    const seasonLoad = heldResponse(() => seasonEnvelope({ lifecycle_phase: "regular_season", status: "active", ...savedRules }));
    globalThis.fetch = rulesFetchMock({}, (method, path) =>
      method === "GET" && path === "/api/v1/seasons/season-1" ? seasonLoad.promise : undefined
    ) as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/rules");
    expect(await screen.findByText("Loading season rules…")).toBeTruthy();
    await settle();
    const versionWindow = versionWindowChannel();

    const loading = await versionWindow.ask({ type: "rules-editor-query" });
    expect(loading.draftId).toBeUndefined();
    const early = await versionWindow.ask({ draftId: "any", rulesText: "# First rules", type: "rules-version-restore" });
    expect(early.refused).toBe(true);

    seasonLoad.release();
    const editor = (await screen.findByLabelText("Rules text")) as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toBe(oldRules));
    const ready = await versionWindow.ask({ type: "rules-editor-query" });
    expect(ready).toEqual(expect.objectContaining({ dirty: false, draftId: expect.any(String) }));
    const taken = await versionWindow.ask({ draftId: ready.draftId, rulesText: "# First rules", type: "rules-version-restore" });
    expect(taken.refused).toBeUndefined();
    await settle();
    expect(editor.value).toBe("# First rules");
    expect(screen.getAllByText("Rules version restored. Save rules to keep this.")).toHaveLength(1);
  });

  it.each([
    ["fails to load", () => jsonResponse({ error: { code: "server_error", message: "Down." } }, { status: 500 })],
    ["is archived", () => seasonEnvelope({ lifecycle_phase: "archived", status: "archived", ...savedRules })]
  ])("refuses a window's Restore when the season's rules %s", async (_case, season) => {
    globalThis.fetch = rulesFetchMock({}, (method, path) =>
      method === "GET" && path === "/api/v1/seasons/season-1" ? season() : undefined
    ) as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/rules");
    await waitFor(() => expect(screen.queryByText("Loading season rules…")).toBeNull());
    await settle();
    const versionWindow = versionWindowChannel();

    expect((await versionWindow.ask({ type: "rules-editor-query" })).draftId).toBeUndefined();
    expect((await versionWindow.ask({ draftId: "any", rulesText: "# First rules", type: "rules-version-restore" })).refused).toBe(
      true
    );
    expect(screen.queryByText("Rules version restored. Save rules to keep this.")).toBeNull();
  });

  it("copies another season's rules into the editor after confirming the replacement", async () => {
    const fetchMock = rulesFetchMock({}, copySourceRoutes);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    await user.click(screen.getByRole("button", { name: "Copy rules from" }));
    const sources = await screen.findByRole("list", { name: "Seasons with saved rules" });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/rules/copy-sources?exclude_season_id=season-1",
      expect.anything()
    );

    await user.click(within(sources).getByRole("button", { name: "Thursday Sealed" }));
    const confirmation = await screen.findByRole("dialog");
    expect(
      within(confirmation).getByText("Replace the current rules text with Thursday Sealed's rules?")
    ).toBeTruthy();
    expect(within(confirmation).getByRole("button", { name: "Replace" }).className).toContain("is-danger");
    await user.click(within(confirmation).getByRole("button", { name: "Cancel" }));
    expect(editor.value).toBe(oldRules);

    await user.click(within(sources).getByRole("button", { name: "Thursday Sealed" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace" }));

    await waitFor(() => expect(editor.value).toBe("# Thursday rules"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rulesWrites(fetchMock)).toHaveLength(0);
  });

  it("keeps the Rules section editor read-only while copied rules load", async () => {
    const copy = heldCopyRoute();
    globalThis.fetch = rulesFetchMock({}, copy.route) as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    await user.click(screen.getByRole("button", { name: "Copy rules from" }));
    const sources = await screen.findByRole("list", { name: "Seasons with saved rules" });
    await user.click(within(sources).getByRole("button", { name: "Thursday Sealed" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace" }));

    await expectReadOnlyUntilCopied(user, editor, copy.release);
  });

  it("keeps Rules saved. and notes it when only the version history refresh fails", async () => {
    let versionListLoads = 0;
    const fetchMock = rulesFetchMock({}, (method, path, body) => {
      if (method === "PUT" && path === "/api/v1/seasons/season-1/rules") {
        return jsonResponse({
          rules_text: (body as { rules_text: string }).rules_text,
          rules_updated_at: "2026-12-01T17:00:00Z",
          rules_updated_by_name: "Commissioner"
        });
      }
      if (path === "/api/v1/seasons/season-1/rules/versions") {
        versionListLoads += 1;
        return versionListLoads > 1 ? jsonResponse({ detail: "Server error" }, { status: 500 }) : undefined;
      }
      return undefined;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    fireEvent.change(editor, { target: { value: "# New rules" } });
    await user.click(screen.getByRole("button", { name: "Save rules" }));
    await confirmStep(user, "Save rules");

    expect(await screen.findByText("Version history could not be refreshed.")).toBeTruthy();
    expect(screen.getByText("Rules saved.")).toBeTruthy();
    expect(screen.getByText("Last updated Dec 1, 2026 by Commissioner")).toBeTruthy();
    expect(screen.queryByText("We could not save the rules.")).toBeNull();
    expect(versionListLoads).toBe(2);
  });

  it("keeps a restored version when a held copy completes afterwards", async () => {
    const copy = heldCopyRoute();
    globalThis.fetch = rulesFetchMock({}, (method, path, body) =>
      path === "/api/v1/seasons/season-1/rules/versions/version-1"
        ? jsonResponse(rulesVersion("version-1", "2026-11-20T15:30:00Z", "Admin Helper", "# First rules"))
        : copy.route(method, path, body)
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    await user.click(screen.getByRole("button", { name: "Copy rules from" }));
    const sources = await screen.findByRole("list", { name: "Seasons with saved rules" });
    await user.click(within(sources).getByRole("button", { name: "Thursday Sealed" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Replace" }));
    await waitFor(() => expect(editor.readOnly).toBe(true));

    const history = screen.getByRole("region", { name: "Version history" });
    await user.click(within((await within(history).findAllByRole("listitem"))[1]).getByRole("button", { name: "View" }));
    await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Restore" }));
    await confirmStep(user, "Restore");
    expect(editor.value).toBe("# First rules");

    copy.release();
    await settle();

    expect(editor.value).toBe("# First rules");
    expect(editor.readOnly).toBe(false);
  });

  it("keeps the newest version history when an older refresh answers last", async () => {
    const versionList = (count: number) =>
      jsonResponse({
        items: Array.from({ length: count }, (_, index) =>
          rulesVersion(`version-${count - index}`, "2026-11-30T18:00:00Z", "Commissioner")
        )
      });
    const historyAfterA = heldResponse(() => versionList(3));
    const historyAfterB = heldResponse(() => versionList(4));
    const heldHistories = [historyAfterA.promise, historyAfterB.promise];
    let versionListLoads = 0;
    globalThis.fetch = rulesFetchMock({}, (method, path, body) => {
      if (method === "PUT" && path === "/api/v1/seasons/season-1/rules") {
        return jsonResponse({
          rules_text: (body as { rules_text: string }).rules_text,
          rules_updated_at: "2026-12-01T17:00:00Z",
          rules_updated_by_name: "Commissioner"
        });
      }
      if (path === "/api/v1/seasons/season-1/rules/versions") {
        versionListLoads += 1;
        // The first load is the page's own; the next two follow saves A and B.
        return versionListLoads === 1 ? undefined : heldHistories[versionListLoads - 2];
      }
      return undefined;
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    const editor = await openRulesEditor();
    const history = screen.getByRole("region", { name: "Version history" });
    expect(await within(history).findAllByRole("listitem")).toHaveLength(2);
    for (const rulesText of ["# A", "# B"]) {
      fireEvent.change(editor, { target: { value: rulesText } });
      await user.click(screen.getByRole("button", { name: "Save rules" }));
      await confirmStep(user, "Save rules");
      await waitFor(() => expect(versionListLoads).toBe(rulesText === "# A" ? 2 : 3));
    }

    historyAfterB.release();
    await waitFor(() => expect(within(history).getAllByRole("listitem")).toHaveLength(4));
    historyAfterA.release();
    await settle();

    expect(within(history).getAllByRole("listitem")).toHaveLength(4);
  });

  it("shows an archived season's rules read-only", async () => {
    globalThis.fetch = rulesFetchMock({ lifecycle_phase: "archived", status: "archived" }) as unknown as typeof fetch;

    const editor = await openRulesEditor();

    expect(editor.readOnly).toBe(true);
    expect(screen.getByText("Archived season rules are read-only.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save rules" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy rules from" })).toBeNull();
  });

  function versionListLoads(fetchMock: ReturnType<typeof rulesFetchMock>) {
    return fetchMock.mock.calls.filter(([path]) => String(path).includes("/seasons/season-1/rules/versions"));
  }

  // Only the season's commissioners and admins can save its rules or list its versions, so a portal user who doesn't run
  // it reads the rules, and the history the server refuses is never asked for (#728).
  it("shows the rules as text, with no editor, Save or history, to a portal user who doesn't run the season", async () => {
    const fetchMock = rulesFetchMock({ current_user_role: "member" }, (_method, path) =>
      path.startsWith("/api/v1/seasons/season-1/rules/versions")
        ? jsonResponse({ error: { code: "forbidden", message: "Not yours." } }, { status: 403 })
        : undefined
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/rules");

    expect(await screen.findByText("Only this season's commissioners or an admin can edit its rules.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Old rules" })).toBeTruthy();
    expect(screen.getByText("Bring sleeves").tagName).toBe("LI");
    expect(screen.queryByLabelText("Rules text")).toBeNull();
    for (const button of ["Save rules", "Copy rules from", "View", "Restore"]) {
      expect(screen.queryByRole("button", { name: button })).toBeNull();
    }
    await settle();
    expect(versionListLoads(fetchMock)).toHaveLength(0);
    expect(screen.queryByRole("region", { name: "Version history" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the rules editable when the version history fails to load (#728)", async () => {
    globalThis.fetch = rulesFetchMock({}, (_method, path) =>
      path === "/api/v1/seasons/season-1/rules/versions"
        ? jsonResponse({ detail: "Server error" }, { status: 500 })
        : undefined
    ) as unknown as typeof fetch;

    await openRulesEditor();

    const history = screen.getByRole("region", { name: "Version history" });
    expect(await within(history).findByText("Version history could not be refreshed.")).toBeTruthy();
    // Nothing is known about the versions, so it doesn't say there are none.
    expect(within(history).queryByText("No saved versions yet.")).toBeNull();
    expect(screen.getByRole("button", { name: "Save rules" })).toBeTruthy();
  });

  it("shows the rules while the version history is still loading (#728)", async () => {
    const versionList = heldResponse(() => jsonResponse({ items: [] }));
    globalThis.fetch = rulesFetchMock({}, (_method, path) =>
      path === "/api/v1/seasons/season-1/rules/versions" ? versionList.promise : undefined
    ) as unknown as typeof fetch;

    await openRulesEditor();

    const history = screen.getByRole("region", { name: "Version history" });
    expect(within(history).getByText("Loading version history…")).toBeTruthy();
    versionList.release();
    expect(await within(history).findByText("No saved versions yet.")).toBeTruthy();
  });

  // Another grant opens the portal, but saving rules needs Season settings write: this commissioner reads the rules and
  // their history, and has no editor for a version window to restore into (#728).
  it("shows the rules and history, with nothing to edit, to a commissioner without Season settings write", async () => {
    const fetchMock = rulesFetchMock({}, (_method, path) => {
      if (path === "/api/v1/auth/me") {
        return verifiedUserResponse(["season_invites.write"]);
      }
      return path === "/api/v1/seasons/season-1/rules/versions/version-1"
        ? jsonResponse(rulesVersion("version-1", "2026-11-20T15:30:00Z", "Admin Helper", "# First rules"))
        : undefined;
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/rules");

    expect(await screen.findByText("Bring sleeves")).toBeTruthy();
    const history = screen.getByRole("region", { name: "Version history" });
    const views = await within(history).findAllByRole("button", { name: "View" });
    expect(screen.queryByLabelText("Rules text")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save rules" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy rules from" })).toBeNull();
    expect(screen.getByText("You don't have permission to edit this season's rules.")).toBeTruthy();
    expect(screen.queryByText("Only this season's commissioners or an admin can edit its rules.")).toBeNull();

    const versionWindow = versionWindowChannel();
    expect((await versionWindow.ask({ type: "rules-editor-query" })).draftId).toBeUndefined();
    expect((await versionWindow.ask({ draftId: "any", rulesText: "# First rules", type: "rules-version-restore" })).refused).toBe(
      true
    );

    await user.click(views[1]);
    const dialog = await screen.findByRole("dialog", { name: /^Version from / });
    expect(within(dialog).getByRole("heading", { name: "First rules" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Restore" })).toBeNull();
    expect(rulesWrites(fetchMock)).toHaveLength(0);
  });

  it("gives an admin who isn't in the season the rules editor", async () => {
    globalThis.fetch = rulesFetchMock({ current_user_role: null }, (_method, path) =>
      path === "/api/v1/auth/me" ? verifiedUserResponse([], ["admin"]) : undefined
    ) as unknown as typeof fetch;

    await openRulesEditor();

    expect(screen.getByRole("button", { name: "Save rules" })).toBeTruthy();
    expect(screen.queryByText("Only this season's commissioners or an admin can edit its rules.")).toBeNull();
  });

  function createSeasonRulesFetchMock(drafts: Record<string, unknown>[] = [], rulesSaveFails = false, canPublish = false) {
    return rulesFetchMock({}, (method, path, body) => {
      if (canPublish && path === "/api/v1/auth/me") {
        return verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]);
      }
      if (path === "/api/v1/seasons/defaults/create") {
        return createSeasonDefaultsResponse();
      }
      if (path.startsWith("/api/v1/seasons/drafts")) {
        return draftListResponse(drafts);
      }
      if (method === "POST" && path === "/api/v1/seasons") {
        return seasonEnvelope({ selected_set: null, selected_set_id: null });
      }
      if (method === "PUT" && path === "/api/v1/seasons/season-1/settings") {
        return seasonEnvelope(savedRules);
      }
      if (method === "PUT" && path === "/api/v1/seasons/season-1/rules") {
        if (rulesSaveFails) {
          return jsonResponse({ detail: "Server error" }, { status: 500 });
        }
        return jsonResponse({
          rules_text: (body as { rules_text: string }).rules_text,
          rules_updated_at: "2026-12-01T17:00:00Z",
          rules_updated_by_name: "Commissioner",
          rules_version: "version-3"
        });
      }
      return copySourceRoutes(method, path, body);
    });
  }

  it("copies rules into a new season on the Create a Season form and sends them with it", async () => {
    const fetchMock = createSeasonRulesFetchMock();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Friday Sealed" } });
    await user.click(screen.getByRole("button", { name: "Copy rules from" }));
    const sources = await screen.findByRole("list", { name: "Seasons with saved rules" });
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/seasons/rules/copy-sources", expect.anything());
    await user.click(within(sources).getByRole("button", { name: "Thursday Sealed" }));

    const editor = screen.getByLabelText("Rules text") as HTMLTextAreaElement;
    await waitFor(() => expect(editor.value).toBe("# Thursday rules"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Rules preview" })).getByRole("heading", {
        name: "Thursday rules"
      })
    ).toBeTruthy();

    await user.click(await findEnabledButton("Save draft"));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons",
        expect.objectContaining({
          body: expect.stringContaining('"rules_text":"# Thursday rules"'),
          method: "POST"
        })
      );
    });
    expect(rulesWrites(fetchMock)).toHaveLength(0);
  });

  it("keeps the Create a Season rules editor read-only while copied rules load", async () => {
    const copy = heldCopyRoute();
    globalThis.fetch = rulesFetchMock({}, (method, path, body) => {
      if (path === "/api/v1/seasons/defaults/create") {
        return createSeasonDefaultsResponse();
      }
      if (path.startsWith("/api/v1/seasons/drafts")) {
        return draftListResponse();
      }
      return copy.route(method, path, body);
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    const editor = (await screen.findByLabelText("Rules text")) as HTMLTextAreaElement;
    await user.click(screen.getByRole("button", { name: "Copy rules from" }));
    const sources = await screen.findByRole("list", { name: "Seasons with saved rules" });
    await user.click(within(sources).getByRole("button", { name: "Thursday Sealed" }));

    await expectReadOnlyUntilCopied(user, editor, copy.release);
  });

  it("drops a held copy when another draft is loaded on the Create a Season form", async () => {
    const copy = heldCopyRoute();
    const fetchMock = rulesFetchMock({}, (method, path, body) => {
      if (path === "/api/v1/seasons/defaults/create") {
        return createSeasonDefaultsResponse();
      }
      if (path.startsWith("/api/v1/seasons/drafts")) {
        return draftListResponse([seasonDetail(savedRules)]);
      }
      if (method === "PUT" && path === "/api/v1/seasons/season-1/settings") {
        return seasonEnvelope(savedRules);
      }
      return copy.route(method, path, body);
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => expect(savedDrafts.disabled).toBe(false));
    await user.click(screen.getByRole("button", { name: "Copy rules from" }));
    const sources = await screen.findByRole("list", { name: "Seasons with saved rules" });
    await user.click(within(sources).getByRole("button", { name: "Thursday Sealed" }));
    await waitFor(() => expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).readOnly).toBe(true));

    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe(oldRules);

    copy.release();
    await settle();

    expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe(oldRules);
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");
    expect(await screen.findByText("Draft saved.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/seasons/season-1/settings",
      expect.objectContaining({ method: "PUT" })
    );
    // The draft keeps its own rules, so nothing is sent to its rules endpoint.
    expect(rulesWrites(fetchMock)).toHaveLength(0);
  });

  it("saves changed rules of a loaded draft along with its settings", async () => {
    const fetchMock = createSeasonRulesFetchMock([seasonDetail(savedRules)]);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");

    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => expect(savedDrafts.disabled).toBe(false));
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
    const editor = screen.getByLabelText("Rules text") as HTMLTextAreaElement;
    expect(editor.value).toBe(oldRules);

    fireEvent.change(editor, { target: { value: "# Draft rules" } });
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/rules",
        expect.objectContaining({
          // With the version the draft loaded (#969).
          body: JSON.stringify({ rules_text: "# Draft rules", rules_version: "version-2" }),
          method: "PUT"
        })
      );
    });
    expect(await screen.findByText("Draft saved.")).toBeTruthy();

    // The next save sends the version the rules save answered.
    fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules, again" } });
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await fireConfirmStep("Save draft");
    await waitFor(() => {
      expect(rulesWrites(fetchMock).at(-1)?.[1]?.body).toBe(
        JSON.stringify({ rules_text: "# Draft rules, again", rules_version: "version-3" })
      );
    });
  });

  it.each(["Save draft", "Save and publish"])(
    "keeps %s's step open with the error and the rules in the editor when the settings save but the rules do not",
    async (action) => {
      const fetchMock = createSeasonRulesFetchMock([seasonDetail(savedRules)], true, true);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");

      const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
      await waitFor(() => expect(savedDrafts.disabled).toBe(false));
      fireEvent.change(savedDrafts, { target: { value: "season-1" } });
      await user.click(screen.getByRole("button", { name: "Load" }));
      await fireConfirmStep("Load draft");
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules" } });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      // The partial save is a failure: the confirm step stays open and says so (#361).
      const step = await findStepDialog(action);
      expect(
        (await within(step).findByRole("alert")).textContent
      ).toBe("Season settings were saved, but the rules could not be saved. Try again.");
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/seasons/season-1/settings",
        expect.objectContaining({ method: "PUT" })
      );
      expect(fetchMock.mock.calls.some(([path]) => String(path).endsWith("/publish"))).toBe(false);
      expect(screen.queryByText("Draft saved.")).toBeNull();
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Draft rules");
      expect(screen.getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
    }
  );

  // The draft form against a draft as the server keeps it (#909). A new season's name is taken, so a save that would make
  // one is refused. `failures` counts the next publishes and detail loads that fail.
  function draftServerFetch(server: ReturnType<typeof settingsServer>, failures: { detail?: number; publish?: number } = {}) {
    const failing = { detail: 0, publish: 0, ...failures };
    return rulesFetchMock({}, (method, path, body) => {
      const fails = (kind: "detail" | "publish") => failing[kind]-- > 0;
      if (path === "/api/v1/auth/me") {
        return verifiedUserResponse(["season_settings.write", "season_lifecycle.write"]);
      }
      if (path === "/api/v1/seasons/defaults/create") {
        return createSeasonDefaultsResponse();
      }
      if (path.startsWith("/api/v1/seasons/drafts")) {
        return draftListResponse(server.season.status === "draft" ? [server.season] : []);
      }
      if (path.startsWith("/api/v1/seasons/commissioner/upcoming")) {
        return upcomingListResponse([server.season]);
      }
      if (method === "GET" && path === "/api/v1/seasons/season-1") {
        return fails("detail") ? jsonResponse({ detail: "Server error" }, { status: 500 }) : jsonResponse({ season: server.season });
      }
      if (method === "PUT" && path === "/api/v1/seasons/season-1/settings") {
        return server.save(body);
      }
      if (method === "PUT" && path === "/api/v1/seasons/season-1/rules") {
        return server.saveRules(body);
      }
      if (method === "POST" && path === "/api/v1/seasons/season-1/publish") {
        return fails("publish") ? jsonResponse({ detail: "Server error" }, { status: 500 }) : server.publish();
      }
      if (method === "POST" && path === "/api/v1/seasons") {
        return jsonResponse(
          { error: { code: "season_name_taken", message: "Another season already uses this name." } },
          { status: 409 }
        );
      }
      return copySourceRoutes(method, path, body);
    });
  }

  function draftWrites(fetchMock: ReturnType<typeof draftServerFetch>): string[] {
    return fetchMock.mock.calls
      .filter(([, init]) => init?.method && init.method !== "GET")
      .map(([path, init]) => `${init?.method} ${String(path)}`);
  }

  async function loadSavedDraft(user: ReturnType<typeof userEvent.setup>) {
    const savedDrafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
    await waitFor(() => expect(savedDrafts.disabled).toBe(false));
    fireEvent.change(savedDrafts, { target: { value: "season-1" } });
    await user.click(screen.getByRole("button", { name: "Load" }));
    await fireConfirmStep("Load draft");
  }

  const SETTINGS_SAVE = "PUT /api/v1/seasons/season-1/settings";

  it.each([
    ["Save draft", "scheduled"],
    ["Save draft", "active"],
    ["Save and publish", "scheduled"],
    ["Save and publish", "active"]
  ])("sends nothing more for a draft that %s finds %s, published elsewhere (#909)", async (action, status) => {
    const server = settingsServer(savedRules);
    const fetchMock = draftServerFetch(server);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/create-season");
    await loadSavedDraft(user);
    // Another tab publishes the draft.
    server.changeElsewhere({ lifecycle_phase: status === "active" ? "regular_season" : "scheduled", status });
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "14" } });
    await user.click(screen.getByRole("button", { name: action }));
    await fireConfirmStep(action);

    const notice = await screen.findByText(/This draft was published elsewhere/);
    expect(within(notice).getByRole("link", { name: "Manage season" }).getAttribute("href")).toBe(
      "/commissioner/seasons/season-1/manage"
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(within(screen.getByLabelText("Saved drafts")).queryByRole("option", { name: "Friday Sealed" })).toBeNull();

    // Neither action has the season any more: each would make a new draft, which the server refuses for its name.
    for (const next of ["Save draft", "Save and publish"]) {
      await user.click(await findEnabledButton(next));
      await fireConfirmStep(next);
      const refused = await findStepDialog(next);
      expect(await within(refused).findByText("Another season already uses this name.")).toBeTruthy();
      await user.click(within(refused).getByRole("button", { name: "Cancel" }));
    }
    expect(draftWrites(fetchMock)).toEqual([SETTINGS_SAVE, "POST /api/v1/seasons", "POST /api/v1/seasons"]);
    expect(server.season).toMatchObject({ season_pack_count: 15, status });
  });

  it.each(["Save draft", "Save and publish"])(
    "keeps rules edited here, unsaved, when %s finds only the settings changed elsewhere (#909)",
    async (action) => {
      const server = settingsServer(savedRules);
      const fetchMock = draftServerFetch(server);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules" } });
      server.changeElsewhere({ deck_minimum_size: 60 });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      expect(await screen.findByText(SETTINGS_STALE)).toBeTruthy();
      expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Draft rules");
      expect(screen.queryByRole("button", { name: "Use the saved rules" })).toBeNull();
      // The refused attempt sent no rules and no publish.
      expect(draftWrites(fetchMock)).toEqual([SETTINGS_SAVE]);
      // Still unsaved, so leaving warns.
      fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
      fireEvent.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));

      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);
      await waitFor(() => {
        expect(draftWrites(fetchMock)).toEqual([
          SETTINGS_SAVE,
          SETTINGS_SAVE,
          "PUT /api/v1/seasons/season-1/rules",
          ...(action === "Save and publish" ? ["POST /api/v1/seasons/season-1/publish"] : [])
        ]);
      });
      expect(server.season).toMatchObject({ deck_minimum_size: 60, rules_text: "# Draft rules" });
    }
  );

  it.each(["Save draft", "Save and publish"])(
    "says when %s finds the rules changed elsewhere too, and Use the saved rules swaps them in (#909)",
    async (action) => {
      const server = settingsServer(savedRules);
      const fetchMock = draftServerFetch(server);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules" } });
      server.changeElsewhere({ deck_minimum_size: 60, rules_text: "# Remote rules" });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      const notice = await screen.findByText(/The rules were changed there too/);
      expect(notice.textContent).toContain(SETTINGS_STALE);
      expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Draft rules");
      expect(draftWrites(fetchMock)).toEqual([SETTINGS_SAVE]);

      await user.click(within(notice).getByRole("button", { name: "Use the saved rules" }));
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Remote rules");
      expect(screen.queryByText(/The rules were changed there too/)).toBeNull();

      // The saved rules are the draft's own again, so the next save sends no rules.
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);
      await waitFor(() => {
        expect(draftWrites(fetchMock)).toEqual([
          SETTINGS_SAVE,
          SETTINGS_SAVE,
          ...(action === "Save and publish" ? ["POST /api/v1/seasons/season-1/publish"] : [])
        ]);
      });
      expect(server.season).toMatchObject({ deck_minimum_size: 60, rules_text: "# Remote rules" });
    }
  );

  it.each(["Save draft", "Save and publish"])(
    "keeps rules cleared after a failed publish when %s then finds the settings changed elsewhere (#909)",
    async (action) => {
      const server = settingsServer({});
      const fetchMock = draftServerFetch(server, { publish: 1 });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# New rules" } });
      await user.click(screen.getByRole("button", { name: "Save and publish" }));
      await fireConfirmStep("Save and publish");
      // The settings and the rules saved; the publish failed.
      const failed = await findStepDialog("Save and publish");
      await within(failed).findByRole("alert");
      await user.click(within(failed).getByRole("button", { name: "Cancel" }));
      expect(server.season).toMatchObject({ rules_text: "# New rules", status: "draft" });

      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "" } });
      server.changeElsewhere({ deck_minimum_size: 60 });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      expect(await screen.findByText(SETTINGS_STALE)).toBeTruthy();
      expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
      // The rules were cleared here, against the rules that save stored, so they stay cleared and unsaved.
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("");
      fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
      fireEvent.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
      expect(draftWrites(fetchMock)).toEqual([
        SETTINGS_SAVE,
        "PUT /api/v1/seasons/season-1/rules",
        "POST /api/v1/seasons/season-1/publish",
        SETTINGS_SAVE
      ]);
    }
  );

  it.each(["Save draft", "Save and publish"])(
    "keeps %s's step open with its edit when the draft can't be loaded after a stale save, and retries (#909)",
    async (action) => {
      const server = settingsServer(savedRules);
      const fetchMock = draftServerFetch(server, { detail: 1 });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "14" } });
      server.changeElsewhere({ deck_minimum_size: 60 });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      // The reload failed, so the step stays open with the refusal and the form keeps the edit.
      const refused = await findStepDialog(action);
      expect(await within(refused).findByText(SETTINGS_STALE)).toBeTruthy();
      expect((screen.getByLabelText("Season packs") as HTMLInputElement).value).toBe("14");
      expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("40");

      // A retry is refused again, and this time the reload shows the draft as it is now, with nothing published.
      await fireConfirmStep(action);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(screen.getByText(SETTINGS_STALE)).toBeTruthy();
      expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
      expect(draftWrites(fetchMock)).toEqual([SETTINGS_SAVE, SETTINGS_SAVE]);
      expect(server.season).toMatchObject({ season_pack_count: 15, status: "draft" });
    }
  );

  const RULES_SAVE = "PUT /api/v1/seasons/season-1/rules";

  function sentRules(fetchMock: ReturnType<typeof draftServerFetch>): unknown[] {
    return rulesWrites(fetchMock).map(([, init]) => JSON.parse(String(init?.body)));
  }

  it.each(["Save draft", "Save and publish"])(
    "keeps rules typed here, unsaved, when %s finds the rules saved elsewhere, then saves them on the saved version (#969)",
    async (action) => {
      const server = settingsServer(savedRules);
      const fetchMock = draftServerFetch(server);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules" } });
      // Another device saves only the rules, so this form's settings save still goes through.
      server.saveRules({ rules_text: "# Remote rules", rules_version: server.season.rules_version });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      const notice = await screen.findByText(/These rules changed since you opened them/);
      expect(notice.textContent).toContain(`${RULES_STALE} Yours are still in the editor, not saved.`);
      expect(within(notice).getByRole("button", { name: "Use the saved rules" })).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Draft rules");
      // The refused rules save stored nothing, and nothing was published.
      expect(draftWrites(fetchMock)).toEqual([SETTINGS_SAVE, RULES_SAVE]);
      expect(server.season).toMatchObject({ rules_text: "# Remote rules", status: "draft" });
      // Still unsaved, so leaving warns.
      fireEvent.click(screen.getByRole("link", { name: "Go to Profile" }));
      fireEvent.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));

      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);
      await waitFor(() => {
        expect(draftWrites(fetchMock)).toEqual([
          SETTINGS_SAVE,
          RULES_SAVE,
          SETTINGS_SAVE,
          RULES_SAVE,
          ...(action === "Save and publish" ? ["POST /api/v1/seasons/season-1/publish"] : [])
        ]);
      });
      // The first save sent the version the draft loaded; the next, the one the reload gave.
      expect(sentRules(fetchMock)).toEqual([
        { rules_text: "# Draft rules", rules_version: "rules-1" },
        { rules_text: "# Draft rules", rules_version: "rules-2" }
      ]);
      expect(server.season).toMatchObject({ rules_text: "# Draft rules" });
    }
  );

  it.each(["Save draft", "Save and publish"])(
    "keeps rules typed here, unsaved, when %s finds the loaded rules saved over and put back elsewhere (#969)",
    async (action) => {
      const server = settingsServer(savedRules);
      const fetchMock = draftServerFetch(server);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules" } });
      // Another device saves other rules, then restores the ones this form loaded: the same text, a newer version.
      server.saveRules({ rules_text: "# Remote rules", rules_version: server.season.rules_version });
      server.saveRules({ rules_text: oldRules, rules_version: server.season.rules_version });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      const notice = await screen.findByText(/These rules changed since you opened them/);
      expect(notice.textContent).toContain(`${RULES_STALE} Yours are still in the editor, not saved.`);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Draft rules");
      expect(draftWrites(fetchMock)).toEqual([SETTINGS_SAVE, RULES_SAVE]);
      expect(server.season).toMatchObject({ rules_text: oldRules, status: "draft" });

      await user.click(within(notice).getByRole("button", { name: "Use the saved rules" }));
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe(oldRules);
      expect(screen.queryByText(/These rules changed since you opened them/)).toBeNull();

      // Typed again, the next save goes through on the restored version.
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules" } });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);
      await waitFor(() => {
        expect(draftWrites(fetchMock)).toEqual([
          SETTINGS_SAVE,
          RULES_SAVE,
          SETTINGS_SAVE,
          RULES_SAVE,
          ...(action === "Save and publish" ? ["POST /api/v1/seasons/season-1/publish"] : [])
        ]);
      });
      expect(sentRules(fetchMock)).toEqual([
        { rules_text: "# Draft rules", rules_version: "rules-1" },
        { rules_text: "# Draft rules", rules_version: "rules-3" }
      ]);
      expect(server.season).toMatchObject({ rules_text: "# Draft rules" });
    }
  );

  it.each(["Save draft", "Save and publish"])(
    "says the rules match the saved copy when %s finds the same rules saved elsewhere, until they're edited again (#969)",
    async (action) => {
      const server = settingsServer(savedRules);
      const fetchMock = draftServerFetch(server);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Draft rules" } });
      // Another device saves the same rules between this form's settings save and its rules save. Earlier, the
      // settings answer would carry them, and the form would send no rules.
      const saveSettings = server.save;
      server.save = (body: unknown) => {
        const answer = saveSettings(body);
        server.save = saveSettings;
        server.saveRules({ rules_text: "# Draft rules", rules_version: server.season.rules_version });
        return answer;
      };
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      expect(await screen.findByText(RULES_MATCH)).toBeTruthy();
      expect(screen.queryByText(/not saved/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Use the saved rules" })).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Draft rules");
      expect(draftWrites(fetchMock)).toEqual([SETTINGS_SAVE, RULES_SAVE]);
      expect(server.season).toMatchObject({ status: "draft" });

      // An edit after that is unsaved again, so the match goes, and the next save sends the reloaded version.
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: "# Other rules" } });
      expect(screen.queryByText(RULES_MATCH)).toBeNull();
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);
      await waitFor(() => {
        expect(draftWrites(fetchMock)).toEqual([
          SETTINGS_SAVE,
          RULES_SAVE,
          SETTINGS_SAVE,
          RULES_SAVE,
          ...(action === "Save and publish" ? ["POST /api/v1/seasons/season-1/publish"] : [])
        ]);
      });
      expect(sentRules(fetchMock)).toEqual([
        { rules_text: "# Draft rules", rules_version: "rules-1" },
        { rules_text: "# Other rules", rules_version: "rules-2" }
      ]);
      expect(server.season).toMatchObject({ rules_text: "# Other rules" });
    }
  );

  it.each(["Save draft", "Save and publish"])(
    "sends no rules when %s finds them saved elsewhere and unedited here (#969)",
    async (action) => {
      const server = settingsServer(savedRules);
      const fetchMock = draftServerFetch(server);
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      await loadSavedDraft(user);
      fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "14" } });
      server.saveRules({ rules_text: "# Remote rules", rules_version: server.season.rules_version });
      await user.click(screen.getByRole("button", { name: action }));
      await fireConfirmStep(action);

      // The form's old copy of the rules never goes back over the newer ones.
      await waitFor(() => {
        expect(draftWrites(fetchMock)).toEqual([
          SETTINGS_SAVE,
          ...(action === "Save and publish" ? ["POST /api/v1/seasons/season-1/publish"] : [])
        ]);
      });
      expect(server.season).toMatchObject({ rules_text: "# Remote rules", season_pack_count: 14 });
      if (action === "Save draft") {
        expect(await screen.findByText("Draft saved.")).toBeTruthy();
        expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("# Remote rules");
      }
    }
  );
});

// The commissioner tools of the retired /seasons/:seasonId/details page (#521).
describe("Commissioner Manage Season", () => {
  type ExtraRoute = (
    method: string,
    path: string,
    body: unknown
  ) => Response | Promise<Response> | undefined;

  // The signed-in Commissioner (user-1) changes their own pool only through the Weekly Add; Member is the one to correct.
  function manageParticipantsResponse(): Response {
    return jsonResponse({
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
          available_actions: ["remove"]
        }
      ],
      pending_invites: [],
      capabilities: { can_invite_users: true, can_remove_participants: true },
      pagination: { limit: 50, offset: 0, has_more: false }
    });
  }

  const helpfulHunter = {
    id: "card-1",
    name: "Helpful Hunter",
    set: { id: "set-1", code: "fdn", name: "Foundations", released_at: "2024-11-15" },
    collector_number: "16",
    rarity: "common",
    mana_cost: "{1}{W}",
    cmc: "2",
    type_line: "Creature - Cat",
    oracle_text: "When Helpful Hunter enters, gain 1 life.",
    image_uris: { small: "https://cards.scryfall.io/small/front/test.jpg" }
  };

  const plains = {
    ...helpfulHunter,
    id: "card-2",
    name: "Plains",
    collector_number: "272",
    type_line: "Basic Land - Plains",
    oracle_text: "({T}: Add {W}.)"
  };

  // A card's own finishes win: a card sync can list fewer (#920).
  function selectedSetCardsResponse(cards: Record<string, unknown>[] = [helpfulHunter]): Response {
    return jsonResponse({
      items: cards.map((card) => ({
        finishes: ["nonfoil", "foil"],
        ...card,
        power: "1",
        toughness: "1",
        colors: ["W"],
        color_identity: ["W"],
        keywords: [],
        layout: "normal"
      })),
      pagination: { limit: 25, offset: 0, has_more: false }
    });
  }

  function poolEntry(
    card: Record<string, unknown>,
    finish: string,
    quantity: number,
    includedBasicLand = false
  ): Record<string, unknown> {
    return {
      id: `entry-${String(card.id)}-${finish}`,
      season_id: "season-1",
      owner_user_id: "user-2",
      card,
      finish,
      quantity,
      updated_at: "2026-05-25T12:00:00Z",
      included_basic_land: includedBasicLand
    };
  }

  function cardPoolEntryResponse(quantity: number): Response {
    return jsonResponse({ entry: poolEntry(helpfulHunter, "foil", quantity) });
  }

  function cardPoolResponse(items: Record<string, unknown>[] = []): Response {
    return jsonResponse({
      pool: {
        season_id: "season-1",
        owner: { id: "user-2", username: "member", display_name: "Member" },
        items,
        pagination: { limit: 100, offset: 0, has_more: false }
      }
    });
  }

  // Answers the section's own loads; `extra` answers anything else a test needs first.
  function manageFetchMock({
    extra = () => undefined,
    permissions = ["season_settings.write"],
    roles = ["member"],
    season = {}
  }: {
    extra?: ExtraRoute;
    permissions?: string[];
    roles?: string[];
    season?: Record<string, unknown>;
  } = {}) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input);
      const method = init?.method ?? "GET";
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const answer = extra(method, path, body);
      if (answer) {
        return answer;
      }
      if (path === "/api/v1/auth/me") {
        return verifiedUserResponse(permissions, roles);
      }
      if (path === "/api/v1/seasons/season-1" && method === "GET") {
        return seasonEnvelope({ active_participant_count: 2, lifecycle_phase: "regular_season", status: "active", ...season });
      }
      if (path.startsWith("/api/v1/seasons/season-1/participants") && method === "GET") {
        return manageParticipantsResponse();
      }
      if (path.startsWith("/api/v1/seasons/season-1/selected-set/cards")) {
        return selectedSetCardsResponse();
      }
      if (path.startsWith("/api/v1/seasons/season-1/card-pools/") && method === "GET") {
        return cardPoolResponse();
      }
      if (path === "/api/v1/seasons/season-1/schedule?view=published") {
        return jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 });
      }
      throw new Error(`Unexpected request: ${method} ${path}`);
    });
  }

  function requestBodies(fetchMock: ReturnType<typeof manageFetchMock>, method: string, pathEnd: string): unknown[] {
    return fetchMock.mock.calls
      .filter(([path, init]) => (init?.method ?? "GET") === method && String(path).endsWith(pathEnd))
      .map(([, init]) => (typeof init?.body === "string" ? JSON.parse(init.body) : undefined));
  }

  async function correctMemberPool(user: ReturnType<typeof userEvent.setup>) {
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");
    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "foil");
    await user.clear(screen.getByLabelText("Quantity for Helpful Hunter"));
    await user.type(screen.getByLabelText("Quantity for Helpful Hunter"), "3");
    await user.click(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }));
  }

  it("opens Manage Season from the Commissioner dashboard", async () => {
    globalThis.fetch = manageFetchMock({
      extra: (_method, path) => {
        if (path === "/api/v1/seasons/commissioner/dashboard") {
          return commissionerDashboardResponse({
            focus: "current",
            season: seasonDetail({ lifecycle_phase: "regular_season", status: "active" }),
            current_week_label: "Week 3"
          });
        }
        if (path.startsWith("/api/v1/seasons/season-1/schedule")) {
          return scheduleEnvelope();
        }
        if (path.startsWith("/api/v1/seasons/season-1/standings")) {
          return standingsResponse();
        }
        return undefined;
      }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner");

    const seasonCard = await screen.findByRole("region", { name: "Friday Sealed" });
    await user.click(within(seasonCard).getByRole("button", { name: "Manage season" }));

    expect(await screen.findByRole("button", { name: "Save settings" })).toBeTruthy();
    const sidebar = screen.getByRole("navigation", { name: "Commissioner portal sections" });
    // The one page highlighted there (#724).
    expect(within(sidebar).getByRole("button", { current: "page", name: "Manage season" })).toBeTruthy();
    expect(screen.queryByText("Message center")).toBeNull();
  });

  it("lists the other seasons that need an action and links each to its Manage page (#628)", async () => {
    globalThis.fetch = manageFetchMock({
      season: { auto_archive_due_at: "2026-09-19", can_archive: true, lifecycle_phase: "archive_ready" },
      extra: (_method, path) => {
        if (path === "/api/v1/seasons/commissioner/dashboard") {
          return commissionerDashboardResponse({
            focus: "current",
            season: seasonDetail({
              id: "season-2",
              lifecycle_phase: "regular_season",
              name: "Saturday Sealed",
              status: "active"
            }),
            current_week_label: "Week 3",
            seasons_needing_action: [
              { id: "season-1", name: "Friday Sealed", action: "archive" },
              { id: "season-3", name: "Spring Sealed", action: "finish_catch_up" }
            ]
          });
        }
        if (path.startsWith("/api/v1/seasons/season-2/schedule")) {
          return scheduleEnvelope();
        }
        if (path.startsWith("/api/v1/seasons/season-2/standings")) {
          return standingsResponse();
        }
        return undefined;
      }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner");

    const list = await screen.findByRole("region", { name: "Other seasons that need you" });
    const [archiveRow, catchUpRow] = within(list).getAllByRole("listitem");
    expect(within(archiveRow).getByText("Ready to archive")).toBeTruthy();
    expect(within(archiveRow).getByRole("button", { name: "Archive Friday Sealed" })).toBeTruthy();
    expect(within(catchUpRow).getByText("In catch-up")).toBeTruthy();
    expect(within(catchUpRow).getByRole("button", { name: "Finish catch-up for Spring Sealed" })).toBeTruthy();
    expect(within(list).getByRole("link", { name: "Spring Sealed" }).getAttribute("href")).toBe(
      "/commissioner/seasons/season-3/manage"
    );

    await user.click(within(list).getByRole("link", { name: "Friday Sealed" }));

    expect(await screen.findByText("Archive due Sat, Sep 19, 2026.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
    const sidebar = screen.getByRole("navigation", { name: "Commissioner portal sections" });
    expect(within(sidebar).getByRole("button", { current: "page", name: "Manage season" })).toBeTruthy();
  });

  it("finishes catch-up for a listed season in its own dialog, then reloads the dashboard (#628)", async () => {
    let dashboardLoads = 0;
    let finishAttempts = 0;
    const fetchMock = manageFetchMock({
      extra: (method, path) => {
        if (path === "/api/v1/seasons/commissioner/dashboard") {
          dashboardLoads += 1;
          return commissionerDashboardResponse({
            focus: "current",
            season: seasonDetail({
              id: "season-2",
              lifecycle_phase: "regular_season",
              name: "Saturday Sealed",
              status: "active"
            }),
            current_week_label: "Week 3",
            // Once catch-up is finished, the season's dates say it has ended, so it needs Archive.
            seasons_needing_action: [
              { id: "season-3", name: "Spring Sealed", action: dashboardLoads === 1 ? "finish_catch_up" : "archive" }
            ]
          });
        }
        if (method === "GET" && path === "/api/v1/seasons/season-3/catch-up") {
          return jsonResponse({ missing_results: [], missing_weekly_adds: [] });
        }
        if (method === "POST" && path === "/api/v1/seasons/season-3/catch-up/finish") {
          finishAttempts += 1;
          return finishAttempts === 1
            ? jsonResponse({ error: { code: "catch_up_conflict", message: "Catch-up changed; try again." } }, { status: 409 })
            : seasonEnvelope({ id: "season-3", name: "Spring Sealed", catch_up: true, in_catch_up: false, status: "active" });
        }
        if (path.startsWith("/api/v1/seasons/season-2/schedule")) {
          return scheduleEnvelope();
        }
        if (path.startsWith("/api/v1/seasons/season-2/standings")) {
          return standingsResponse();
        }
        return undefined;
      }
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner");

    const list = await screen.findByRole("region", { name: "Other seasons that need you" });
    await user.click(within(list).getByRole("button", { name: "Finish catch-up for Spring Sealed" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish catch-up" });
    expect(
      await within(dialog).findByText(
        "Every past match has a result and every player has a Weekly Add for each past week."
      )
    ).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/seasons/season-3/catch-up", expect.anything());
    fireEvent.click(within(dialog).getByRole("button", { name: "Finish catch-up" }));
    // A failure stays in the dialog with the error, so the commissioner can retry (#361).
    expect(await within(dialog).findByText("Catch-up changed; try again.")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Finish catch-up" })).toBe(dialog);
    expect(dashboardLoads).toBe(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "Finish catch-up" }));

    expect(await screen.findByText("Catch-up finished.")).toBeTruthy();
    expect(requestBodies(fetchMock, "POST", "/catch-up/finish")).toHaveLength(2);
    expect(fetchMock).not.toHaveBeenCalledWith("/api/v1/seasons/season-2/catch-up/finish", expect.anything());
    expect(screen.queryByRole("dialog", { name: "Finish catch-up" })).toBeNull();
    // The dashboard reloaded: the focus stays, and the finished season now needs Archive.
    expect(dashboardLoads).toBe(2);
    expect(screen.getByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
    expect(
      await within(screen.getByRole("region", { name: "Other seasons that need you" })).findByRole("button", {
        name: "Archive Spring Sealed"
      })
    ).toBeTruthy();
  });

  // Keep catch-up on A, then open B: A's late answer must never fill or unlock B's dialog (#628).
  it.each([
    { name: "A answers while B is still checking", aAnswer: "nothing missing", aFirst: true },
    { name: "A answers after B", aAnswer: "nothing missing", aFirst: false },
    { name: "A fails while B is still checking", aAnswer: "error", aFirst: true }
  ])("shows only the open season's catch-up checklist: $name", async ({ aAnswer, aFirst }) => {
    const statusA = deferredResponse();
    const statusB = deferredResponse();
    const fetchMock = manageFetchMock({
      extra: (method, path) => {
        if (path === "/api/v1/seasons/commissioner/dashboard") {
          return commissionerDashboardResponse({
            focus: "current",
            season: seasonDetail({
              id: "season-2",
              lifecycle_phase: "regular_season",
              name: "Saturday Sealed",
              status: "active"
            }),
            current_week_label: "Week 3",
            seasons_needing_action: [
              { id: "season-3", name: "Spring Sealed", action: "finish_catch_up" },
              { id: "season-4", name: "Winter Sealed", action: "finish_catch_up" }
            ]
          });
        }
        if (method === "GET" && path === "/api/v1/seasons/season-3/catch-up") {
          return statusA.promise;
        }
        if (method === "GET" && path === "/api/v1/seasons/season-4/catch-up") {
          return statusB.promise;
        }
        if (path.startsWith("/api/v1/seasons/season-2/schedule")) {
          return scheduleEnvelope();
        }
        if (path.startsWith("/api/v1/seasons/season-2/standings")) {
          return standingsResponse();
        }
        return undefined;
      }
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const nothingMissing = "Every past match has a result and every player has a Weekly Add for each past week.";
    const answerA = () =>
      answerLate(
        statusA.answer,
        aAnswer === "error"
          ? jsonResponse({ error: { code: "catch_up_failed", message: "Spring Sealed check failed." } }, { status: 500 })
          : jsonResponse({ missing_results: [], missing_weekly_adds: [] })
      );
    const answerB = () =>
      answerLate(
        statusB.answer,
        jsonResponse({
          missing_results: [
            { match_id: "match-1", round_number: 2, player_one_name: "Commissioner", player_two_name: "Ember Mage" }
          ],
          missing_weekly_adds: []
        })
      );

    renderAt("/commissioner");

    const list = await screen.findByRole("region", { name: "Other seasons that need you" });
    await user.click(within(list).getByRole("button", { name: "Finish catch-up for Spring Sealed" }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Finish catch-up" })).getByRole("button", { name: "Keep catch-up" }));
    expect(screen.queryByRole("dialog", { name: "Finish catch-up" })).toBeNull();
    await user.click(within(list).getByRole("button", { name: "Finish catch-up for Winter Sealed" }));
    const dialog = await screen.findByRole("dialog", { name: "Finish catch-up" });
    expect(fetchMock).toHaveBeenCalledWith("/api/v1/seasons/season-4/catch-up", expect.anything());
    const confirm = () => within(dialog).getByRole("button", { name: "Finish catch-up" }) as HTMLButtonElement;

    if (aFirst) {
      await answerA();
      // B is still checking: A's answer neither shows nor unlocks Finish.
      expect(within(dialog).getByText("Checking what is missing…")).toBeTruthy();
      expect(within(dialog).queryByRole("alert")).toBeNull();
      expect(confirm().disabled).toBe(true);
      await answerB();
    } else {
      await answerB();
      await answerA();
    }

    expect(within(dialog).getByText("Week 2: Commissioner vs Ember Mage")).toBeTruthy();
    expect(within(dialog).queryByText(nothingMissing)).toBeNull();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(confirm().disabled).toBe(false);
  });

  it("lets commissioners update settings and remove participants, and warns before leaving unsaved settings", async () => {
    const setup = { lifecycle_phase: "scheduled", status: "scheduled" };
    const fetchMock = manageFetchMock({
      season: setup,
      extra: (method, path) => {
        if (method === "PUT" && path === "/api/v1/seasons/season-1/settings") {
          return seasonEnvelope({ ...setup, active_participant_count: 2, deck_minimum_size: 60, participant_limit: 9 });
        }
        if (method === "DELETE" && path === "/api/v1/seasons/season-1/participants/user-2") {
          return new Response(null, { status: 204 });
        }
        return undefined;
      }
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    const settingsForm = (await screen.findByRole("button", { name: "Save settings" })).closest("form") as HTMLElement;
    expect(within(settingsForm).queryByLabelText("Playoff slots")).toBeNull();
    expect(within(settingsForm).getByText("All players make the playoffs. With 8 players: an 8-player bracket.")).toBeTruthy();
    // Roles and statuses by their display names (#686).
    const participants = screen.getByRole("region", { name: "Participants" });
    expect(
      within(participants)
        .getAllByRole("row")
        .slice(1)
        .map((row) => Array.from(row.querySelectorAll("td"), (cell) => cell.textContent).slice(0, 2))
    ).toEqual([
      ["Commissioner", "Active"],
      ["Member", "Active"]
    ]);
    const seasonPacksHelpId = within(settingsForm).getByLabelText("Season packs").getAttribute("aria-describedby");
    expect(document.getElementById(seasonPacksHelpId ?? "")?.textContent).toBe("Include 1 pack per bye week.");
    await user.selectOptions(screen.getByLabelText("Participant limit"), "9");
    expect(
      within(settingsForm).getByText("All players make the playoffs. With 9 players: play-in 8 vs 9, then an 8-player bracket.")
    ).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Deck minimum size"), "60");
    // Leaving with the settings unsaved asks first; Stay keeps them (#361).
    await user.click(screen.getByRole("link", { name: "Go to Profile" }));
    const leaveDialog = await findLeaveDialog();
    expect(within(leaveDialog).getByText("You have unsaved changes to this form. Leave without saving?")).toBeTruthy();
    await user.click(within(leaveDialog).getByRole("button", { name: "Stay" }));
    expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    expect(within(await findStepDialog("Save settings")).getByText("Save settings for Friday Sealed?")).toBeTruthy();
    await confirmStep(user, "Save settings");
    expect(await screen.findByText("Season settings saved.")).toBeTruthy();
    expect(requestBodies(fetchMock, "PUT", "/settings").at(-1)).toMatchObject({
      deck_minimum_size: 60,
      participant_limit: 9,
      playoff_slots: 4
    });
    // Create a Season publishes drafts and the dashboard's member search sends invites (#521).
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
    expect(screen.queryByLabelText("Invitee user id")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Remove Member" }));
    const removeDialog = await findStepDialog("Remove player");
    expect(within(removeDialog).getByText("Remove Member from Friday Sealed? This can't be undone in the app.")).toBeTruthy();
    expect(within(removeDialog).getByRole("button", { name: "Remove player" }).className).toContain("is-danger");
    await confirmStep(user, "Remove player");

    expect(await screen.findByText("Participant removed.")).toBeTruthy();
    expect(requestBodies(fetchMock, "DELETE", "/participants/user-2")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Remove Member" })).toBeNull();
  });

  it("refuses a save from settings another device changed since the page opened, and reloads them (#909)", async () => {
    const server = settingsServer({ active_participant_count: 2, lifecycle_phase: "scheduled", status: "scheduled" });
    globalThis.fetch = manageFetchMock({
      extra: (method, path, body) => {
        if (method === "GET" && path === "/api/v1/seasons/season-1") {
          return jsonResponse({ season: server.season });
        }
        return method === "PUT" && path === "/api/v1/seasons/season-1/settings" ? server.save(body) : undefined;
      }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    expect(((await screen.findByLabelText("Season packs")) as HTMLSelectElement).value).toBe("15");
    // An admin, or the commissioner's phone, saves a new deck minimum.
    server.changeElsewhere({ deck_minimum_size: 60 });
    await user.selectOptions(screen.getByLabelText("Season packs"), "16");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");

    expect(await screen.findByText(SETTINGS_STALE)).toBeTruthy();
    expect(server.season).toMatchObject({ deck_minimum_size: 60, season_pack_count: 15 });
    // The form shows the season as it is now, so nothing is left unsaved or puts the old minimum back.
    expect((screen.getByLabelText("Deck minimum size") as HTMLSelectElement).value).toBe("60");
    expect((screen.getByLabelText("Season packs") as HTMLSelectElement).value).toBe("15");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Saved again from the reloaded form, then once more with the version that save answered.
    await user.selectOptions(screen.getByLabelText("Season packs"), "16");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");
    expect(await screen.findByText("Season settings saved.")).toBeTruthy();
    expect(screen.queryByText(SETTINGS_STALE)).toBeNull();
    await user.selectOptions(screen.getByLabelText("Participant limit"), "9");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");
    await waitFor(() => {
      expect(server.season).toMatchObject({ deck_minimum_size: 60, participant_limit: 9, season_pack_count: 16 });
    });
  });

  it("names the selected set, not its ID, before and after a new pick (#686)", async () => {
    globalThis.fetch = manageFetchMock({
      season: { lifecycle_phase: "draft", status: "draft" },
      extra: (_method, path) => (path.startsWith("/api/v1/cards/sets/search") ? setSearchResponse("aether") : undefined)
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    const settingsForm = (await screen.findByRole("button", { name: "Save settings" })).closest("form") as HTMLElement;
    const primarySet = within(settingsForm).getByRole("button", { name: "Primary deck set" });
    expect(primarySet.textContent).toBe("Foundations (FDN)");
    expect(within(settingsForm).queryByText(/set-1/)).toBeNull();
    await user.click(primarySet);
    await user.click(await within(settingsForm).findByRole("checkbox", { name: "Aetherdrift (DFT)" }));
    expect(primarySet.textContent).toBe("Aetherdrift (DFT)");
  });

  it("asks before archiving a season with a danger button, and Cancel sends nothing (#361)", async () => {
    const fetchMock = manageFetchMock({
      season: { auto_archive_due_at: "2026-09-19", can_archive: true },
      extra: (method, path) =>
        method === "POST" && path === "/api/v1/seasons/season-1/archive"
          ? seasonEnvelope({ lifecycle_phase: "archived", status: "archived" })
          : undefined
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    // A calendar date, not the stored one. Nothing archives a season on its own (#628).
    expect(await screen.findByText("Archive due Sat, Sep 19, 2026.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = await findStepDialog("Archive season");
    expect(within(dialog).getByText("Archive Friday Sealed? This can't be undone in the app.")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Archive season" }).className).toContain("is-danger");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(requestBodies(fetchMock, "POST", "/archive")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Archive" }));
    await confirmStep(user, "Archive season");
    expect(await screen.findByText("Season archived.")).toBeTruthy();
    expect(requestBodies(fetchMock, "POST", "/archive")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("filters sets as you type, and Enter there never opens Save settings (#726)", async () => {
    const fetchMock = manageFetchMock({
      season: { lifecycle_phase: "draft", status: "draft" },
      extra: (_method, path) => (path.startsWith("/api/v1/cards/sets/search") ? setSearchResponse("aether") : undefined)
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Primary deck set" }));
    await user.type(screen.getByLabelText("Filter primary deck set sets"), "aether{Enter}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByRole("checkbox", { name: "Aetherdrift (DFT)" })).toBeTruthy();
    const searches = fetchMock.mock.calls
      .map(([path]) => String(path))
      .filter((path) => path.startsWith("/api/v1/cards/sets/search"));
    expect(new URL(searches.at(-1)!, "http://localhost").searchParams.get("q")).toBe("aether");

    // Enter in the other settings still saves.
    await user.type(screen.getByLabelText("Season start date"), "{Enter}");
    expect(await findStepDialog("Save settings")).toBeTruthy();
  });

  it("saves the shared default for an empty pack field in Manage Season", async () => {
    // #642: an empty pack box saved 0 packs.
    const setup = { lifecycle_phase: "draft", status: "draft" };
    const fetchMock = manageFetchMock({
      season: setup,
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/settings" ? seasonEnvelope(setup) : undefined
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    // A value a select does not list leaves the field empty.
    fireEvent.change(await screen.findByLabelText("Initial pack count"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Season packs"), { target: { value: "" } });
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");
    expect(await screen.findByText("Season settings saved.")).toBeTruthy();
    expect(requestBodies(fetchMock, "PUT", "/settings").at(-1)).toMatchObject({
      initial_pack_count: SEASON_SETTING_DEFAULTS.initialPackCount,
      season_pack_count: SEASON_SETTING_DEFAULTS.seasonPackCount
    });
  });

  it("shows only the last search's sets when an older one answers after it (#726)", async () => {
    const older = deferredResponse();
    globalThis.fetch = manageFetchMock({
      season: { lifecycle_phase: "draft", status: "draft" },
      extra: (_method, path) =>
        path.startsWith("/api/v1/cards/sets/search")
          ? new URL(path, "http://localhost").searchParams.get("q")
            ? setSearchResponse("aether")
            : older.promise
          : undefined
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Primary deck set" }));
    await user.type(screen.getByLabelText("Filter primary deck set sets"), "aether");
    expect(await screen.findByRole("checkbox", { name: "Aetherdrift (DFT)" })).toBeTruthy();
    await answerLate(older.answer, jsonResponse({ items: [], pagination: { has_more: false, limit: 50, offset: 0 } }));
    expect(screen.getByRole("checkbox", { name: "Aetherdrift (DFT)" })).toBeTruthy();
    expect(screen.queryByText("No sets found.")).toBeNull();
  });

  // The server's rule: never a draft, then after the playoff end date, and never in catch-up. Finalizing the final
  // alone doesn't open it.
  it.each([
    {
      name: "for a draft, even past its playoff end date",
      season: {
        lifecycle_phase: "draft",
        playoff_end_date: "2020-09-12",
        playoff_start_date: "2020-09-05",
        season_end_date: "2020-08-29",
        season_start_date: "2020-06-06",
        status: "draft"
      },
      reason: "Draft seasons can't be archived."
    },
    {
      name: "before the playoffs end",
      season: { auto_archive_due_at: "2026-09-19" },
      reason: "Opens after the playoffs end on Sat, Sep 12, 2026."
    },
    {
      name: "with the final finalized before the playoff end date",
      season: { lifecycle_phase: "playoffs", status: "completed" },
      reason: "Opens after the playoffs end on Sat, Sep 12, 2026."
    },
    {
      name: "in catch-up",
      season: { catch_up: true, in_catch_up: true, lifecycle_phase: "archive_ready", status: "completed" },
      reason: "Finish catch-up first."
    },
    {
      name: "without a playoff end date",
      season: { playoff_end_date: null, playoff_start_date: null },
      reason: "Opens after the season's last day."
    }
  ])("says why Archive is off $name (#726)", async ({ reason, season }) => {
    globalThis.fetch = manageFetchMock({ season }) as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    const lifecycle = await screen.findByRole("region", { name: "Lifecycle" });
    const archive = within(lifecycle).getByRole("button", { name: "Archive" }) as HTMLButtonElement;
    expect(archive.disabled).toBe(true);
    expect(document.getElementById(archive.getAttribute("aria-describedby") ?? "")?.textContent).toBe(reason);
    expect(within(lifecycle).queryByText("Archive due Sat, Sep 19, 2026.") !== null).toBe(
      "auto_archive_due_at" in season
    );
  });

  it("gives no reason while Archive is on, while it archives, or once the season is archived (#726)", async () => {
    const archived = deferredResponse();
    globalThis.fetch = manageFetchMock({
      season: { can_archive: true, lifecycle_phase: "archive_ready", status: "completed" },
      extra: (method) => (method === "POST" ? archived.promise : undefined)
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    const lifecycle = await screen.findByRole("region", { name: "Lifecycle" });
    const reasons = () => within(lifecycle).queryByText(/^(Opens after|Finish catch-up first)/);
    const archive = within(lifecycle).getByRole("button", { name: "Archive" });
    expect(archive.getAttribute("aria-describedby")).toBeNull();
    expect(reasons()).toBeNull();

    await user.click(archive);
    await confirmStep(user, "Archive season");
    expect((await within(lifecycle).findByText("Archiving")).closest("button")?.disabled).toBe(true);
    expect(reasons()).toBeNull();

    archived.answer(seasonEnvelope({ lifecycle_phase: "archived", status: "archived" }));
    await waitFor(() => expect(within(lifecycle).queryByRole("button")).toBeNull());
    expect(reasons()).toBeNull();

    // An archived season's pools are closed to every correction, so no owner's line says to pick another player.
    const owner = screen.getByLabelText("Season vault owner") as HTMLSelectElement;
    for (const ownerId of ["user-1", "user-2"]) {
      await user.selectOptions(owner, ownerId);
      expect(document.getElementById(owner.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
        "This season has ended; its pools can't change."
      );
    }
  });

  it("says in both modes why your own pool has no controls, until another player is picked (#726)", async () => {
    globalThis.fetch = manageFetchMock() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    const owner = (await screen.findByLabelText("Season vault owner")) as HTMLSelectElement;
    const ownerHelp = () => document.getElementById(owner.getAttribute("aria-describedby") ?? "")?.textContent;
    const ownPoolHelp = "Your own pool changes only through your Weekly Add. Pick another player to correct theirs.";
    expect(owner.value).toBe("user-1");
    expect(ownerHelp()).toBe(ownPoolHelp);
    await user.click(screen.getByRole("button", { name: "Adjust a Weekly Add" }));
    expect(ownerHelp()).toBe(ownPoolHelp);

    await user.selectOptions(owner, "user-2");
    expect(owner.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(ownPoolHelp)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Correct the pool" }));
    expect(screen.queryByText(ownPoolHelp)).toBeNull();

    await user.selectOptions(owner, "user-1");
    expect(ownerHelp()).toBe(ownPoolHelp);
  });

  it("suggests no other player for your own pool once the season is completed (#726)", async () => {
    globalThis.fetch = manageFetchMock({
      season: { lifecycle_phase: "playoffs", status: "completed" }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    const owner = (await screen.findByLabelText("Season vault owner")) as HTMLSelectElement;
    expect(owner.value).toBe("user-1");
    expect(document.getElementById(owner.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Your own pool changes only through your Weekly Add."
    );

    await user.selectOptions(owner, "user-2");
    expect(owner.getAttribute("aria-describedby")).toBeNull();
    expect(screen.queryByText(/Your own pool changes only|This season has ended/)).toBeNull();
  });

  it("lets commissioners change a running season's pack totals down to what the pools allow", async () => {
    // #459: Season 4 goes from 15 to 16 season packs.
    const draftFavorites = { id: "set-2", code: "dft", name: "Draft Favorites" };
    const season = {
      secondary_selected_set: draftFavorites,
      secondary_selected_set_id: "set-2",
      additional_selected_sets: [draftFavorites],
      additional_selected_set_ids: ["set-2"],
      secondary_season_pack_count: 2,
      include_commissioner_as_member: false,
      min_season_pack_count: 12,
      min_initial_pack_count: 6,
      initial_pack_count_locked: true
    };
    const belowPool = "Season packs can't go below 12: a player already has 12 packs' worth of cards.";
    const settingsResponses = [
      jsonResponse({ error: { code: "season_pack_count_below_pool", message: belowPool } }, { status: 422 }),
      seasonEnvelope({ lifecycle_phase: "regular_season", status: "active", ...season, season_pack_count: 16 })
    ];
    const fetchMock = manageFetchMock({
      season,
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/settings" ? settingsResponses.shift() : undefined
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    const settingsForm = (await screen.findByRole("button", { name: "Save settings" })).closest("form") as HTMLElement;
    const seasonPacks = within(settingsForm).getByLabelText("Season packs");
    const describedBy = (element: HTMLElement) =>
      (element.getAttribute("aria-describedby") ?? "")
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" ");
    expect(describedBy(seasonPacks)).toBe("Include 1 pack per bye week. Lowest allowed now: 12.");
    const initialPacks = within(settingsForm).getByLabelText("Initial pack count") as HTMLSelectElement;
    expect(initialPacks.disabled).toBe(true);
    expect(describedBy(initialPacks)).toBe("Pre-Week 1 has closed.");

    await user.selectOptions(seasonPacks, "11");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");

    await waitFor(() => {
      expect(describedBy(seasonPacks)).toBe(`Include 1 pack per bye week. Lowest allowed now: 12. ${belowPool}`);
    });
    expect(seasonPacks.getAttribute("aria-invalid")).toBe("true");
    // The refused save keeps the confirm step open with the reason (#361).
    const refused = await findStepDialog("Save settings");
    expect(within(refused).getByRole("alert").textContent).toBe(belowPool);
    await user.click(within(refused).getByRole("button", { name: "Cancel" }));

    await user.selectOptions(seasonPacks, "16");
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");

    expect(await screen.findByText("Season settings saved.")).toBeTruthy();
    expect(within(settingsForm).queryByText(belowPool)).toBeNull();
    expect((within(settingsForm).getByLabelText("Season packs") as HTMLSelectElement).value).toBe("16");
    // The fields left alone keep the season's values.
    expect(requestBodies(fetchMock, "PUT", "/settings").at(-1)).toMatchObject({
      additional_selected_set_ids: ["set-2"],
      include_commissioner_as_member: false,
      initial_pack_count: 6,
      season_pack_count: 16,
      secondary_season_pack_count: 2
    });
  });

  it("shows the server's reason when the regular season would end before the schedule's last round (#587)", async () => {
    beforeTheSeason();
    const setup = { lifecycle_phase: "scheduled", status: "scheduled" };
    const beforeLastWeek = "The schedule's last week starts after the regular season ends.";
    const fetchMock = manageFetchMock({
      season: setup,
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/settings"
          ? jsonResponse({ error: { code: "schedule_exceeds_regular_season", message: beforeLastWeek } }, { status: 422 })
          : undefined
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    // The form sets no date limit of its own; the server says why (AID-506).
    fireEvent.change(await screen.findByLabelText("Regular season end date"), { target: { value: "2026-07-11" } });
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");

    const refused = await findStepDialog("Save settings");
    await waitFor(() => {
      expect(within(refused).getByRole("alert").textContent).toBe(beforeLastWeek);
    });
    expect(requestBodies(fetchMock, "PUT", "/settings").at(-1)).toMatchObject({ season_end_date: "2026-07-11" });
    expect(screen.queryByText("Season settings saved.")).toBeNull();
  });

  it("shows the server's reason when the season would start off its week start day (#600)", async () => {
    beforeTheSeason();
    const setup = { lifecycle_phase: "scheduled", status: "scheduled" };
    const offWeekStartDay = "The season must start on its week start day.";
    const fetchMock = manageFetchMock({
      season: setup,
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/settings"
          ? jsonResponse({ error: { code: "season_start_not_on_week_start_day", message: offWeekStartDay } }, { status: 422 })
          : undefined
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    // Wednesday 2026-06-10, with weeks starting on Saturday; the form leaves the rule to the server.
    fireEvent.change(await screen.findByLabelText("Season start date"), { target: { value: "2026-06-10" } });
    await user.click(screen.getByRole("button", { name: "Save settings" }));
    await confirmStep(user, "Save settings");

    const refused = await findStepDialog("Save settings");
    await waitFor(() => {
      expect(within(refused).getByRole("alert").textContent).toBe(offWeekStartDay);
    });
    expect(requestBodies(fetchMock, "PUT", "/settings").at(-1)).toMatchObject({
      season_start_date: "2026-06-10",
      week_start_day: "saturday"
    });
    expect(screen.queryByText("Season settings saved.")).toBeNull();
  });

  it.each([
    {
      blanked: "Season start date",
      label: "Regular season end date",
      message: "Season end date must be on or after season start date.",
      valid: "2026-08-29",
      wrong: "2026-06-05"
    },
    {
      blanked: "Regular season end date",
      label: "Playoff start date",
      message: "Playoff start date must be after regular season end date.",
      valid: "2026-09-05",
      wrong: "2026-08-29"
    },
    {
      blanked: "Playoff start date",
      label: "Playoff end date",
      message: "Playoff end date must be on or after playoff start date.",
      valid: "2026-09-12",
      wrong: "2026-09-04"
    }
  ])("shows a wrong $label next to it and refuses Save settings with focus there (#727)", async (rule) => {
    beforeTheSeason();
    const fetchMock = manageFetchMock({ season: { lifecycle_phase: "scheduled", status: "scheduled" } });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    const date = (await screen.findByLabelText(rule.label)) as HTMLInputElement;
    const saveSettings = screen.getByRole("button", { name: "Save settings" });
    expect(date.getAttribute("aria-invalid")).toBeNull();

    fireEvent.change(date, { target: { value: rule.wrong } });
    expect(date.getAttribute("aria-invalid")).toBe("true");
    expect(describedByText(date)).toBe(rule.message);
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(1);

    fireEvent.click(saveSettings);
    expect(document.activeElement).toBe(date);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(requestBodies(fetchMock, "PUT", "/settings")).toEqual([]);

    // With one date of the pair blank there is nothing to compare.
    const blanked = screen.getByLabelText(rule.blanked) as HTMLInputElement;
    const storedDate = blanked.value;
    fireEvent.change(blanked, { target: { value: "" } });
    expect(screen.queryByText(rule.message)).toBeNull();
    fireEvent.change(blanked, { target: { value: storedDate } });
    expect(screen.getByText(rule.message)).toBeTruthy();

    fireEvent.change(date, { target: { value: rule.valid } });
    expect(screen.queryByText(rule.message)).toBeNull();
    expect(date.getAttribute("aria-invalid")).toBeNull();
    expect(date.getAttribute("aria-describedby")).toBeNull();
    fireEvent.click(saveSettings);
    expect(await findStepDialog("Save settings")).toBeTruthy();
  });

  it("moves a refused Save settings to the first wrong date on the page (#727)", async () => {
    beforeTheSeason();
    const fetchMock = manageFetchMock({ season: { lifecycle_phase: "scheduled", status: "scheduled" } });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    const seasonEnd = await screen.findByLabelText("Regular season end date");
    fireEvent.change(screen.getByLabelText("Playoff end date"), { target: { value: "2026-06-01" } });
    fireEvent.change(screen.getByLabelText("Playoff start date"), { target: { value: "2026-06-02" } });
    fireEvent.change(seasonEnd, { target: { value: "2026-06-03" } });
    expect(document.querySelectorAll('[aria-invalid="true"]')).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(document.activeElement).toBe(seasonEnd);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requestBodies(fetchMock, "PUT", "/settings")).toEqual([]);
  });

  // The server refuses it too: a published season that lost a date never archives on time (#911).
  it.each(["Season start date", "Regular season end date", "Playoff start date", "Playoff end date"])(
    "marks %s required on a published season and refuses Save settings when it is cleared (#911)",
    async (label) => {
      beforeTheSeason();
      const fetchMock = manageFetchMock({ season: { lifecycle_phase: "scheduled", status: "scheduled" } });
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      renderAt("/commissioner/seasons/season-1/manage");

      const date = (await screen.findByLabelText(label)) as HTMLInputElement;
      expect(date.closest("label")?.querySelector(".psl-commissioner-required")).not.toBeNull();
      // The mark is hidden from screen readers, so the input says it is required before it is cleared, once it is on
      // (the start date waits for the published schedule check).
      await waitFor(() => expect(date.disabled).toBe(false));
      expect(date.getAttribute("aria-required")).toBe("true");
      fireEvent.change(date, { target: { value: "" } });
      expect(date.getAttribute("aria-invalid")).toBe("true");
      expect(date.getAttribute("aria-required")).toBe("true");
      expect(describedByText(date)).toBe(`${label} can't be removed once the season is published.`);

      fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
      expect(document.activeElement).toBe(date);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(requestBodies(fetchMock, "PUT", "/settings")).toEqual([]);
    }
  );

  it("still lets a draft clear a date (#911)", async () => {
    beforeTheSeason();
    globalThis.fetch = manageFetchMock({ season: { lifecycle_phase: "draft", status: "draft" } }) as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    const seasonEnd = (await screen.findByLabelText("Regular season end date")) as HTMLInputElement;
    expect(seasonEnd.closest("label")?.querySelector(".psl-commissioner-required")).toBeNull();
    expect(seasonEnd.getAttribute("aria-required")).toBeNull();
    fireEvent.change(seasonEnd, { target: { value: "" } });
    expect(seasonEnd.getAttribute("aria-invalid")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await findStepDialog("Save settings")).toBeTruthy();
  });

  it("still saves a published season that never had a playoff end (#911)", async () => {
    beforeTheSeason();
    globalThis.fetch = manageFetchMock({
      season: { lifecycle_phase: "scheduled", playoff_end_date: null, status: "scheduled" }
    }) as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    const playoffEnd = (await screen.findByLabelText("Playoff end date")) as HTMLInputElement;
    expect(playoffEnd.value).toBe("");
    expect(playoffEnd.getAttribute("aria-invalid")).toBeNull();
    // Only a date the season has is required; its other dates still are.
    expect(playoffEnd.getAttribute("aria-required")).toBeNull();
    expect(screen.getByLabelText("Playoff start date").getAttribute("aria-required")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await findStepDialog("Save settings")).toBeTruthy();
  });

  it("gives a locked date no required state, since it can't be cleared (#911)", async () => {
    // After the playoffs start, every date is locked.
    vi.useFakeTimers({ now: new Date("2026-09-06T16:00:00Z"), toFake: ["Date"] });
    globalThis.fetch = manageFetchMock() as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    await screen.findByLabelText("Season start date");
    for (const label of ["Season start date", "Regular season end date", "Playoff start date", "Playoff end date"]) {
      const date = screen.getByLabelText(label) as HTMLInputElement;
      expect(date.disabled).toBe(true);
      expect(date.getAttribute("aria-required")).toBeNull();
    }
  });

  it("drops the server's old pack refusal when a wrong date refuses the next Save settings (#727)", async () => {
    beforeTheSeason();
    const belowPool = "Season packs can't go below 12: a player already has 12 packs' worth of cards.";
    const fetchMock = manageFetchMock({
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/settings"
          ? jsonResponse({ error: { code: "season_pack_count_below_pool", message: belowPool } }, { status: 422 })
          : undefined
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    const seasonPacks = await screen.findByLabelText("Season packs");
    const seasonEnd = screen.getByLabelText("Regular season end date");
    fireEvent.change(seasonPacks, { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await fireConfirmStep("Save settings");
    await waitFor(() => expect(seasonPacks.getAttribute("aria-invalid")).toBe("true"));
    fireEvent.click(within(await findStepDialog("Save settings")).getByRole("button", { name: "Cancel" }));

    fireEvent.change(seasonPacks, { target: { value: "15" } });
    fireEvent.change(seasonEnd, { target: { value: "2026-06-05" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));

    expect(Array.from(document.querySelectorAll('[aria-invalid="true"]'))).toEqual([seasonEnd]);
    expect(screen.queryByText(belowPool)).toBeNull();
    expect(document.activeElement).toBe(seasonEnd);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requestBodies(fetchMock, "PUT", "/settings")).toHaveLength(1);
  });

  // The card pool corrections' rows show only a card's name and line; its name opens the shared card details.
  async function openCardDetails(card: Record<string, unknown> & { name: string }) {
    globalThis.fetch = manageFetchMock({
      extra: (method, path) =>
        method === "GET" && path.startsWith("/api/v1/seasons/season-1/selected-set/cards")
          ? selectedSetCardsResponse([card])
          : undefined
    }) as unknown as typeof fetch;
    const user = userEvent.setup();
    renderAt("/commissioner/seasons/season-1/manage");
    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    const opener = await screen.findByRole("button", { name: card.name });
    await user.click(opener);
    return { details: screen.getByRole("dialog", { name: /details$/ }), opener, user };
  }

  it("opens a selected-set card's details from its name, and goes back to the name on close", async () => {
    const { details, opener, user } = await openCardDetails(helpfulHunter);

    expect(within(details).getByText("Foundations (FDN) #16")).toBeTruthy();
    expect(within(details).getByText("Creature - Cat")).toBeTruthy();
    expect(within(details).getByText("Foil")).toBeTruthy();
    // The portal's own line height must not reach the shared window.
    expect(browserCascadedValue(details.closest(".psl-vault-card-detail-modal")!, "line-height")).toBe("1.5");
    // Beside the settings and the other dialogs, never in them.
    expect(details.closest("form, article")).toBeNull();
    await user.keyboard("{Escape}");
    expect(details.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
  });

  it("shows a framed card with the card's name and mana cost when a selected-set card image fails to load (#683)", async () => {
    const { details } = await openCardDetails(helpfulHunter);
    fireEvent.error(details.querySelector("img.psl-card-modal-image") as HTMLElement);

    expect(details.querySelector("img.psl-card-modal-image")).toBeNull();
    const fallback = details.querySelector(".psl-card-modal-image.psl-card-image-fallback");
    expect(fallback?.textContent).toContain("Helpful Hunter");
    expect(fallback?.querySelector('[aria-label="Mana cost 1 W"]')).toBeTruthy();
  });

  it("shows the rules text of every half of a split card from the selected set (#838)", async () => {
    // As the sync saves it: the card's own text is its first half's, every half's is under "parts".
    const { details } = await openCardDetails({
      ...helpfulHunter,
      id: "card-3",
      name: "Alive // Well",
      mana_cost: "{3}{G} // {W}",
      type_line: "Sorcery // Sorcery",
      oracle_text: "Create a 3/3 green Centaur creature token.",
      image_uris: {
        small: "https://cards.scryfall.io/small/front/alive-well.jpg",
        parts: [
          { name: "Alive", oracle_text: "Create a 3/3 green Centaur creature token." },
          { name: "Well", oracle_text: "You gain 2 life for each creature you control." }
        ]
      }
    });

    expect(within(details).getAllByText("Create a 3/3 green Centaur creature token.")).toHaveLength(1);
    expect(within(details).getByText("You gain 2 life for each creature you control.")).toBeTruthy();
  });

  it("shows a selected-set card's own rules text when its halves carry no text (#838)", async () => {
    const { details } = await openCardDetails({
      ...helpfulHunter,
      image_uris: { ...helpfulHunter.image_uris, parts: [{}, {}] }
    });

    expect(within(details).getByText("When Helpful Hunter enters, gain 1 life.")).toBeTruthy();
  });

  it("lets commissioners correct another participant's pool, but not their own", async () => {
    const entryResponses = [
      jsonResponse({ error: { code: "pool_locked", message: "The season pool is locked." } }, { status: 409 }),
      cardPoolEntryResponse(3)
    ];
    const fetchMock = manageFetchMock({
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/card-pool/entries" ? entryResponses.shift() : undefined
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    // The owner starts as the commissioner, who changes their own pool only through the Weekly Add.
    expect(screen.queryByRole("button", { name: "Save Helpful Hunter quantity" })).toBeNull();
    await correctMemberPool(user);
    // Saving a quantity confirms first; an error keeps the step open (#361).
    const dialog = await findStepDialog("Save quantity");
    expect(within(dialog).getByText("Set Helpful Hunter (Foil) to 3 in this season pool?")).toBeTruthy();
    expect(requestBodies(fetchMock, "PUT", "/card-pool/entries")).toHaveLength(0);
    await confirmStep(user, "Save quantity");
    expect(await within(await findStepDialog("Save quantity")).findByText("The season pool is locked.")).toBeTruthy();
    expect(screen.queryByText("Quantity saved.")).toBeNull();
    await confirmStep(user, "Save quantity");
    expect(await screen.findByText("Quantity saved.")).toBeTruthy();

    expect(requestBodies(fetchMock, "PUT", "/card-pool/entries")).toEqual([
      { card_printing_id: "card-1", finish: "foil", owner_user_id: "user-2", quantity: 3, expected_quantity: 0 },
      { card_printing_id: "card-1", finish: "foil", owner_user_id: "user-2", quantity: 3, expected_quantity: 0 }
    ]);
  });

  it("starts each quantity box at the player's count for that finish and reloads the counts after a save (#548)", async () => {
    // A small server: the pool read returns what the quantity save wrote. Plains is only the
    // included basic land, which is not stored, so its box starts at 0.
    const stored: Record<string, number> = { nonfoil: 3 };
    const fetchMock = manageFetchMock({
      extra: (method, path, body) => {
        if (path.startsWith("/api/v1/seasons/season-1/selected-set/cards")) {
          return selectedSetCardsResponse([helpfulHunter, plains]);
        }
        if (method === "GET" && path.startsWith("/api/v1/seasons/season-1/card-pools/user-2?")) {
          return cardPoolResponse([
            ...Object.entries(stored).map(([finish, quantity]) => poolEntry(helpfulHunter, finish, quantity)),
            poolEntry(plains, "nonfoil", 1, true)
          ]);
        }
        if (method === "PUT" && path === "/api/v1/seasons/season-1/card-pool/entries") {
          const { finish, quantity } = body as { finish: string; quantity: number };
          stored[finish] = quantity;
          return jsonResponse({ entry: poolEntry(helpfulHunter, finish, quantity) });
        }
        return undefined;
      }
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const quantityBox = (name = "Helpful Hunter") =>
      screen.getByLabelText(`Quantity for ${name}`) as HTMLInputElement;
    const finishSelect = () => screen.getByLabelText("Finish for Helpful Hunter");

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");
    await waitFor(() => expect(quantityBox().value).toBe("3"));
    expect(quantityBox("Plains").value).toBe("0");
    await user.selectOptions(finishSelect(), "foil");
    expect(quantityBox().value).toBe("0");

    // An empty box is refused before any request.
    await user.clear(quantityBox());
    await user.click(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }));
    expect(screen.getByText("Enter a quantity.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requestBodies(fetchMock, "PUT", "/card-pool/entries")).toHaveLength(0);

    await user.type(quantityBox(), "2");
    await user.click(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }));
    await confirmStep(user, "Save quantity");
    expect(await screen.findByText("Quantity saved.")).toBeTruthy();
    expect(requestBodies(fetchMock, "PUT", "/card-pool/entries")).toEqual([
      { card_printing_id: "card-1", finish: "foil", owner_user_id: "user-2", quantity: 2, expected_quantity: 0 }
    ]);
    expect(quantityBox().value).toBe("2");
    // The reloaded pool gives each finish its new count.
    await user.selectOptions(finishSelect(), "nonfoil");
    expect(quantityBox().value).toBe("3");
    await user.selectOptions(finishSelect(), "foil");
    await waitFor(() => expect(quantityBox().value).toBe("2"));
  });

  // A small server for the two rows below: it refuses a quantity save from any count but the stored one (#970), and
  // can hold the owner's next pool load. Plains is a stored row here, not the included basic land.
  function staleCheckingPool(stored: Record<string, number>) {
    const cards: Record<string, Record<string, unknown>> = { "card-1": helpfulHunter, "card-2": plains };
    const pool = () =>
      cardPoolResponse(
        Object.entries(stored).map(([cardId, quantity]) => poolEntry(cards[cardId], "nonfoil", quantity))
      );
    let held: ReturnType<typeof deferredResponse> | null = null;
    const fetchMock = manageFetchMock({
      extra: (method, path, body) => {
        if (path.startsWith("/api/v1/seasons/season-1/selected-set/cards")) {
          return selectedSetCardsResponse([helpfulHunter, plains]);
        }
        if (method === "GET" && path.startsWith("/api/v1/seasons/season-1/card-pools/user-2?")) {
          return held?.promise ?? pool();
        }
        if (method === "PUT" && path === "/api/v1/seasons/season-1/card-pool/entries") {
          const put = body as { card_printing_id: string; expected_quantity: number; quantity: number };
          if (put.expected_quantity !== (stored[put.card_printing_id] ?? 0)) {
            return jsonResponse({ error: { code: "card_pool_entry_stale", message: staleMessage } }, { status: 409 });
          }
          stored[put.card_printing_id] = put.quantity;
          return jsonResponse({ entry: poolEntry(cards[put.card_printing_id], "nonfoil", put.quantity) });
        }
        return undefined;
      }
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return {
      fetchMock,
      holdNextLoad: () => {
        held = deferredResponse();
      },
      // Answers the held load with the pool as it is now.
      answerHeld: async () => {
        if (!held) {
          throw new Error("No pool load is held.");
        }
        const { answer } = held;
        held = null;
        await answerLate(answer, pool());
      }
    };
  }

  const staleMessage = "This card's quantity changed since you opened it. Check it and save again.";
  const quantityBoxFor = (name: string) => screen.getByLabelText(`Quantity for ${name}`) as HTMLInputElement;

  async function typeQuantity(user: ReturnType<typeof userEvent.setup>, name: string, quantity: string) {
    await user.clear(quantityBoxFor(name));
    await user.type(quantityBoxFor(name), quantity);
  }

  async function saveQuantity(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(screen.getByRole("button", { name: `Save ${name} quantity` }));
    await confirmStep(user, "Save quantity");
  }

  it("keeps the count a draft started from, so another row's reload can't let an old draft through (#970)", async () => {
    const stored: Record<string, number> = { "card-1": 2, "card-2": 1 };
    const server = staleCheckingPool(stored);
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");
    await waitFor(() => expect(quantityBoxFor("Helpful Hunter").value).toBe("2"));
    // Meaning to take one off the 2 it shows, the commissioner types 1 and leaves it unsaved.
    await typeQuantity(user, "Helpful Hunter", "1");
    // The player's Weekly Add makes it 3; then Plains is saved, and the pool reloads with the 3.
    stored["card-1"] = 3;
    server.holdNextLoad();
    await typeQuantity(user, "Plains", "2");
    await saveQuantity(user, "Plains");
    expect(await screen.findByText("Quantity saved.")).toBeTruthy();
    await server.answerHeld();

    // The draft stays as typed, and its save says it saw 2: the server refuses it.
    expect(quantityBoxFor("Helpful Hunter").value).toBe("1");
    await saveQuantity(user, "Helpful Hunter");

    expect(await screen.findByText(staleMessage)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(quantityBoxFor("Helpful Hunter").value).toBe("3"));
    expect(stored["card-1"]).toBe(3);

    // A fresh edit of the reloaded count goes through.
    await typeQuantity(user, "Helpful Hunter", "2");
    await saveQuantity(user, "Helpful Hunter");
    await waitFor(() => expect(stored["card-1"]).toBe(2));
    expect(screen.queryByText(staleMessage)).toBeNull();
    const sent = { finish: "nonfoil", owner_user_id: "user-2" };
    expect(requestBodies(server.fetchMock, "PUT", "/card-pool/entries")).toEqual([
      { ...sent, card_printing_id: "card-2", quantity: 2, expected_quantity: 1 },
      { ...sent, card_printing_id: "card-1", quantity: 1, expected_quantity: 2 },
      { ...sent, card_printing_id: "card-1", quantity: 2, expected_quantity: 3 }
    ]);
    expect(stored).toEqual({ "card-1": 2, "card-2": 2 });
  });

  it("takes no quantity until the player's pool has loaded, then sends each row's loaded count (#970)", async () => {
    // Helpful Hunter has 3 stored copies; Plains has none, so no row.
    const stored: Record<string, number> = { "card-1": 3 };
    const server = staleCheckingPool(stored);
    server.holdNextLoad();
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");
    for (const name of ["Helpful Hunter", "Plains"]) {
      expect(quantityBoxFor(name).disabled).toBe(true);
      expect((screen.getByRole("button", { name: `Save ${name} quantity` }) as HTMLButtonElement).disabled).toBe(true);
    }
    await user.type(quantityBoxFor("Plains"), "1");
    expect(quantityBoxFor("Plains").value).toBe("");
    expect(screen.queryByRole("dialog")).toBeNull();

    await server.answerHeld();

    expect(quantityBoxFor("Helpful Hunter").value).toBe("3");
    expect(quantityBoxFor("Plains").value).toBe("0");
    await typeQuantity(user, "Helpful Hunter", "4");
    await saveQuantity(user, "Helpful Hunter");
    expect(await screen.findByText("Quantity saved.")).toBeTruthy();
    await typeQuantity(user, "Plains", "1");
    await saveQuantity(user, "Plains");
    await waitFor(() => expect(stored["card-2"]).toBe(1));
    const sent = { finish: "nonfoil", owner_user_id: "user-2" };
    expect(requestBodies(server.fetchMock, "PUT", "/card-pool/entries")).toEqual([
      { ...sent, card_printing_id: "card-1", quantity: 4, expected_quantity: 3 },
      { ...sent, card_printing_id: "card-2", quantity: 1, expected_quantity: 0 }
    ]);
    expect(screen.queryByText(staleMessage)).toBeNull();
  });

  // #920: a card sync listed Helpful Hunter as non-foil only (or hunterFinishes) after Member's foil pick locked;
  // Savannah Lions is a second row. A small server keeps Member's stored copies ("card-1:foil") as saves and
  // adjustments leave them; a row at 0 is deleted, as the server does. With failReload, every pool read after a write
  // fails.
  function droppedFoilFetchMock(
    stored: Record<string, number>,
    { failReload = false, hunterFinishes = ["nonfoil"] } = {}
  ) {
    const nonfoilOnly = { ...helpfulHunter, finishes: hunterFinishes };
    const savannahLions = { ...helpfulHunter, id: "card-3", name: "Savannah Lions", collector_number: "30" };
    const cardOf = (cardId: string) =>
      [nonfoilOnly, savannahLions].find((card) => card.id === cardId) ?? expect.unreachable(`Unknown card ${cardId}`);
    let hasWritten = false;
    const store = (cardId: string, finish: string, quantity: number) => {
      hasWritten = true;
      if (quantity > 0) {
        stored[`${cardId}:${finish}`] = quantity;
      } else {
        delete stored[`${cardId}:${finish}`];
      }
      return poolEntry(cardOf(cardId), finish, quantity);
    };
    return manageFetchMock({
      extra: (method, path, body) => {
        if (path.startsWith("/api/v1/seasons/season-1/selected-set/cards") || path.startsWith("/api/v1/cards/search?")) {
          return selectedSetCardsResponse([nonfoilOnly, savannahLions]);
        }
        if (method === "GET" && path.startsWith("/api/v1/seasons/season-1/card-pools/user-2?")) {
          if (failReload && hasWritten) {
            return jsonResponse({ error: { code: "internal_error", message: "Internal error." } }, { status: 500 });
          }
          return cardPoolResponse(
            Object.entries(stored).map(([key, quantity]) => {
              const [cardId, finish] = key.split(":");
              return poolEntry(cardOf(cardId), finish, quantity);
            })
          );
        }
        if (method === "PUT" && path === "/api/v1/seasons/season-1/card-pool/entries") {
          const {
            card_printing_id: cardId,
            expected_quantity: seen,
            finish,
            quantity
          } = body as {
            card_printing_id: string;
            expected_quantity: number;
            finish: string;
            quantity: number;
          };
          // A save from any count but the stored one is refused, as the server does (#970).
          if (seen !== (stored[`${cardId}:${finish}`] ?? 0)) {
            return jsonResponse({ error: { code: "card_pool_entry_stale", message: staleMessage } }, { status: 409 });
          }
          return jsonResponse({ entry: store(cardId, finish, quantity) });
        }
        if (method === "POST" && path === "/api/v1/seasons/season-1/card-pool/weekly-adjustments") {
          const { card_printing_id: cardId, finish, quantity_delta: delta } = body as {
            card_printing_id: string;
            finish: string;
            quantity_delta: number;
          };
          const held = stored[`${cardId}:${finish}`] ?? 0;
          return jsonResponse({ intake: { id: "intake-1" }, entry: store(cardId, finish, held + delta) });
        }
        return undefined;
      }
    });
  }

  type CorrectionView = "Correct the pool" | "Adjust a Weekly Add";

  function finishChoices(): string[] {
    const select = screen.getByLabelText("Finish for Helpful Hunter") as HTMLSelectElement;
    return Array.from(select.options, (option) => option.value);
  }

  // Member's Helpful Hunter row in a Card pool corrections view, once Member's pool offers the held dropped finish,
  // which is then picked: foil, or `dropped` after the `choices` offered.
  async function openDroppedFoil(
    user: ReturnType<typeof userEvent.setup>,
    view: CorrectionView,
    { choices = ["nonfoil", "foil"], dropped = "foil" } = {}
  ) {
    renderAt("/commissioner/seasons/season-1/manage");
    await screen.findByRole("button", { name: "Browse set" });
    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");
    if (view === "Adjust a Weekly Add") {
      const views = screen.getByRole("group", { name: "Card pool corrections view" });
      await user.click(within(views).getByRole("button", { name: view }));
    }
    await user.click(screen.getByRole("button", { name: /^Browse sets?$/ }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    await waitFor(() => expect(finishChoices()).toEqual(choices));
    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), dropped);
  }

  // Sets Member's foil copies to 0, or takes one out of the week's Weekly Add.
  async function lowerDroppedFoil(user: ReturnType<typeof userEvent.setup>, view: CorrectionView) {
    if (view === "Correct the pool") {
      await user.clear(screen.getByLabelText("Quantity for Helpful Hunter"));
      await user.type(screen.getByLabelText("Quantity for Helpful Hunter"), "0");
      await user.click(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }));
      await confirmStep(user, "Save quantity");
      expect(await screen.findByText("Quantity saved.")).toBeTruthy();
      return;
    }
    await user.type(screen.getByLabelText("Quantity change for Helpful Hunter"), "-1");
    await user.click(screen.getByRole("button", { name: "Adjust Helpful Hunter" }));
    await confirmStep(user, "Adjust");
    expect(await screen.findByText("Weekly Add adjusted.")).toBeTruthy();
  }

  it.each([
    ["Correct the pool", "PUT", "/card-pool/entries", { quantity: 0, expected_quantity: 1 }],
    ["Adjust a Weekly Add", "POST", "/card-pool/weekly-adjustments", { quantity_delta: -1 }]
  ] as const)("lets %s lower a held finish a card sync dropped (#920)", async (view, method, pathEnd, change) => {
    const fetchMock = droppedFoilFetchMock({ "card-1:foil": 1 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    await openDroppedFoil(user, view);
    if (view === "Correct the pool") {
      // The box starts at the held copies.
      expect((screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement).value).toBe("1");
    }
    await lowerDroppedFoil(user, view);

    expect(requestBodies(fetchMock, method, pathEnd)).toEqual([
      expect.objectContaining({ card_printing_id: "card-1", finish: "foil", owner_user_id: "user-2", ...change })
    ]);
  });

  it.each([
    ["Correct the pool", "Quantity for Helpful Hunter", "2", "Save Helpful Hunter quantity"],
    ["Adjust a Weekly Add", "Quantity change for Helpful Hunter", "1", "Adjust Helpful Hunter"]
  ] as const)("sends no increase of a held finish a card sync dropped in %s (#920)", async (view, box, typed, save) => {
    const fetchMock = droppedFoilFetchMock({ "card-1:foil": 1 });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();

    await openDroppedFoil(user, view);
    await user.clear(screen.getByLabelText(box));
    await user.type(screen.getByLabelText(box), typed);
    await user.click(screen.getByRole("button", { name: save }));

    expect(screen.getByText("Helpful Hunter no longer comes in Foil, so its copies can only go down.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(requestBodies(fetchMock, "PUT", "/card-pool/entries")).toEqual([]);
    expect(requestBodies(fetchMock, "POST", "/card-pool/weekly-adjustments")).toEqual([]);
  });

  it.each(["Correct the pool", "Adjust a Weekly Add"] as const)(
    "offers no foil once %s leaves none of a finish a card sync dropped (#920)",
    async (view) => {
      globalThis.fetch = droppedFoilFetchMock({ "card-1:foil": 1, "card-1:nonfoil": 2 }) as unknown as typeof fetch;
      const user = userEvent.setup();

      await openDroppedFoil(user, view);
      await lowerDroppedFoil(user, view);

      await waitFor(() => expect(finishChoices()).toEqual(["nonfoil"]));
      expect((screen.getByLabelText("Finish for Helpful Hunter") as HTMLSelectElement).value).toBe("nonfoil");
      if (view === "Correct the pool") {
        // The box shows the non-foil copies, not the 0 just saved for foil.
        expect((screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement).value).toBe("2");
      }
    }
  );

  it("drops an unsaved adjustment with its finish when another row's reload takes that finish away (#920)", async () => {
    // Helpful Hunter lists non-foil and foil; Member also holds an etched copy a card sync dropped.
    const stored: Record<string, number> = { "card-1:etched": 1 };
    const fetchMock = droppedFoilFetchMock(stored, { hunterFinishes: ["nonfoil", "foil"] });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const changeBox = () => screen.getByLabelText("Quantity change for Helpful Hunter") as HTMLInputElement;
    const adjustButton = () => screen.getByRole("button", { name: "Adjust Helpful Hunter" }) as HTMLButtonElement;

    await openDroppedFoil(user, "Adjust a Weekly Add", { choices: ["nonfoil", "foil", "etched"], dropped: "etched" });
    await user.type(changeBox(), "-1");
    // Another session takes out the last etched copy; adjusting Savannah Lions reloads Member's whole pool.
    delete stored["card-1:etched"];
    await user.type(screen.getByLabelText("Quantity change for Savannah Lions"), "1");
    await user.click(screen.getByRole("button", { name: "Adjust Savannah Lions" }));
    await confirmStep(user, "Adjust");
    expect(await screen.findByText("Weekly Add adjusted.")).toBeTruthy();

    await waitFor(() => expect(finishChoices()).toEqual(["nonfoil", "foil"]));
    // The -1 was typed for etched, so non-foil starts blank, and Adjust waits for a new change.
    expect(changeBox().value).toBe("");
    expect(adjustButton().disabled).toBe(true);
    // Picking foil carries the blank shown, never the hidden etched -1.
    await user.selectOptions(screen.getByLabelText("Finish for Helpful Hunter"), "foil");
    expect(changeBox().value).toBe("");
    expect(adjustButton().disabled).toBe(true);
    await user.type(changeBox(), "2");
    expect(adjustButton().disabled).toBe(false);
    await user.click(adjustButton());
    await confirmStep(user, "Adjust");

    await waitFor(() =>
      expect(requestBodies(fetchMock, "POST", "/card-pool/weekly-adjustments")).toEqual([
        expect.objectContaining({ card_printing_id: "card-3", finish: "nonfoil", quantity_delta: 1 }),
        expect.objectContaining({ card_printing_id: "card-1", finish: "foil", quantity_delta: 2 })
      ])
    );
  });

  it("takes a dropped finish set to 0 out of the choices at once, even when the pool reload fails (#920)", async () => {
    globalThis.fetch = droppedFoilFetchMock(
      { "card-1:foil": 1, "card-1:nonfoil": 2 },
      { failReload: true }
    ) as unknown as typeof fetch;
    const user = userEvent.setup();

    await openDroppedFoil(user, "Correct the pool");
    await lowerDroppedFoil(user, "Correct the pool");
    expect(await screen.findByText("This player's card pool couldn't be loaded.")).toBeTruthy();

    // The save's answer took foil out of the cached pool, so no increase of it can be picked.
    expect(finishChoices()).toEqual(["nonfoil"]);
    expect((screen.getByLabelText("Finish for Helpful Hunter") as HTMLSelectElement).value).toBe("nonfoil");
    expect((screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement).value).toBe("2");
  });

  it("sends the shown finish's count, never a dropped finish's draft base, once a reload takes that finish away (#920, #970)", async () => {
    const stored: Record<string, number> = { "card-1:foil": 1, "card-1:nonfoil": 2 };
    const fetchMock = droppedFoilFetchMock(stored);
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    const hunterBox = () => screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement;

    await openDroppedFoil(user, "Correct the pool");
    // A draft for the 1 dropped foil copy, left unsaved.
    await user.clear(hunterBox());
    await user.type(hunterBox(), "0");
    // Another session takes out the foil copy; saving Savannah Lions reloads Member's whole pool without it.
    delete stored["card-1:foil"];
    await user.clear(screen.getByLabelText("Quantity for Savannah Lions"));
    await user.type(screen.getByLabelText("Quantity for Savannah Lions"), "1");
    await user.click(screen.getByRole("button", { name: "Save Savannah Lions quantity" }));
    await confirmStep(user, "Save quantity");
    expect(await screen.findByText("Quantity saved.")).toBeTruthy();

    await waitFor(() => expect(finishChoices()).toEqual(["nonfoil"]));
    // The box stands in with non-foil's 2 copies, and a save from it says it saw those 2.
    expect(hunterBox().value).toBe("2");
    await user.clear(hunterBox());
    await user.type(hunterBox(), "1");
    await user.click(screen.getByRole("button", { name: "Save Helpful Hunter quantity" }));
    await confirmStep(user, "Save quantity");

    await waitFor(() => expect(stored["card-1:nonfoil"]).toBe(1));
    expect(screen.queryByText(staleMessage)).toBeNull();
    const sent = { owner_user_id: "user-2", finish: "nonfoil" };
    expect(requestBodies(fetchMock, "PUT", "/card-pool/entries")).toEqual([
      { ...sent, card_printing_id: "card-3", quantity: 1, expected_quantity: 0 },
      { ...sent, card_printing_id: "card-1", quantity: 1, expected_quantity: 2 }
    ]);
  });

  it("shows the server's reason when a pool rule refuses the quantity (#537, #539)", async () => {
    const openPick = "This card is in the player's open Weekly Add; change it there.";
    const ended = "This season has ended; its pools can't change.";
    const entryResponses = [
      jsonResponse({ error: { code: "card_pool_copies_in_open_weekly_add", message: openPick } }, { status: 422 }),
      jsonResponse({ error: { code: "season_archived", message: ended } }, { status: 422 }),
      jsonResponse({ error: { code: "invalid_quantity", message: "A card count can't be below 0." } }, { status: 422 })
    ];
    globalThis.fetch = manageFetchMock({
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/card-pool/entries" ? entryResponses.shift() : undefined
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    await correctMemberPool(user);
    // Each refusal stays in the confirm step with the server's reason, whatever its 422 code (#538).
    for (const reason of [openPick, ended, "A card count can't be below 0."]) {
      await confirmStep(user, "Save quantity");
      expect(await within(await findStepDialog("Save quantity")).findByText(reason)).toBeTruthy();
    }
    expect(screen.queryByText("Quantity saved.")).toBeNull();
  });

  it("shows admins the quantity controls only for another participant's pool", async () => {
    globalThis.fetch = manageFetchMock({
      permissions: [],
      roles: ["member", "admin"],
      season: { current_user_role: "member" }
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save Helpful Hunter quantity" })).toBeNull();

    await user.selectOptions(screen.getByLabelText("Season vault owner"), "user-2");

    expect(screen.getByRole("button", { name: "Save Helpful Hunter quantity" })).toBeTruthy();
  });

  it("quietly resets the quantity form when the server refuses the edit as a player's own", async () => {
    globalThis.fetch = manageFetchMock({
      extra: (method, path) =>
        method === "PUT" && path === "/api/v1/seasons/season-1/card-pool/entries"
          ? jsonResponse(
              {
                error: {
                  code: "card_pool_player_edit_not_allowed",
                  message: "Your season pool changes only through the Weekly Add."
                }
              },
              { status: 403 }
            )
          : undefined
    }) as unknown as typeof fetch;
    const user = userEvent.setup();

    renderAt("/commissioner/seasons/season-1/manage");

    await user.click(await screen.findByRole("button", { name: "Browse set" }));
    expect(await screen.findByText("Helpful Hunter")).toBeTruthy();
    await correctMemberPool(user);
    await confirmStep(user, "Save quantity");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
      expect((screen.getByLabelText("Quantity for Helpful Hunter") as HTMLInputElement).value).toBe("0");
    });
    expect((screen.getByLabelText("Finish for Helpful Hunter") as HTMLSelectElement).value).toBe("nonfoil");
    expect(screen.getByRole("button", { name: "Save Helpful Hunter quantity" })).toBeTruthy();
    expect(screen.queryByText("You do not have access to that PSL area.")).toBeNull();
    expect(screen.queryByText("Your season pool changes only through the Weekly Add.")).toBeNull();
    expect(screen.queryByText("Quantity saved.")).toBeNull();
  });

  it("shows a commissioner who does not run this season no tools", async () => {
    const fetchMock = manageFetchMock({ season: { current_user_role: "member" } });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    expect(await screen.findByText("You do not have permission to manage this season.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Browse set" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
    expect(fetchMock.mock.calls.some(([path]) => String(path).includes("/participants"))).toBe(false);
  });

  it("keeps players without Commissioner permissions out before loading the season", async () => {
    const fetchMock = manageFetchMock({ permissions: [] });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    renderAt("/commissioner/seasons/season-1/manage");

    expect(await screen.findByText("You do not have permission to view this page.")).toBeTruthy();
    expect(fetchMock.mock.calls.some(([path]) => String(path) === "/api/v1/seasons/season-1")).toBe(false);
  });
});

describe("Commissioner portal sidebar and the ways to every season (#724)", () => {
  const DASHBOARD = "/api/v1/seasons/commissioner/dashboard";
  const UPCOMING = "/api/v1/seasons/commissioner/upcoming";
  const PLAYOFFS = "/api/v1/seasons/season-1/playoffs";
  const friday = { id: "season-1", lifecycle_phase: "regular_season", name: "Friday Sealed", status: "active" };
  const saturday = { ...friday, id: "season-2", name: "Saturday Sealed" };

  type Answers = Record<string, () => Response | Promise<Response>>;

  const serverError = () =>
    jsonResponse({ error: { code: "internal_error", message: "Internal error." } }, { status: 500 });

  function dashboardOf(season: Record<string, unknown>, overrides: Record<string, unknown> = {}): Response {
    return commissionerDashboardResponse({ focus: "current", season: seasonDetail(season), ...overrides });
  }

  function BrowserHistory() {
    const { pathname, state } = useLocation();
    const navigate = useNavigate();
    return (
      <>
        <output aria-label="Path">{pathname}</output>
        <output aria-label="History state">{JSON.stringify(state)}</output>
        <button onClick={() => void navigate(-1)} type="button">
          Browser Back
        </button>
        <button onClick={() => void navigate(1)} type="button">
          Browser Forward
        </button>
      </>
    );
  }

  // Friday Sealed is in focus. Each path's answer is read at every request, so a test can change it.
  async function renderPortal(history: string | string[], answers: Answers = {}) {
    const routes: Answers = {
      // Schedule write for Publish and Edit match (#728).
      "/api/v1/auth/me": () =>
        verifiedUserResponse(["season_settings.write", "season_lifecycle.write", "schedule.write"]),
      [DASHBOARD]: () => dashboardOf(friday),
      [UPCOMING]: () => upcomingListResponse(),
      "/api/v1/seasons/season-1": () => seasonEnvelope(friday),
      "/api/v1/seasons/season-1/participants": () => participantsResponse(),
      "/api/v1/seasons/season-1/rules/versions": () => jsonResponse({ items: [] }),
      "/api/v1/seasons/season-2": () => seasonEnvelope(saturday),
      "/api/v1/seasons/season-2/participants": () => participantsResponse(),
      "/api/v1/seasons/season-2/rules/versions": () => jsonResponse({ items: [] }),
      ...answers
    };
    const requests: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost").pathname;
      requests.push(path);
      return routes[path]?.() ?? jsonResponse({ error: { code: "not_found", message: "Not found." } }, { status: 404 });
    }) as unknown as typeof fetch;
    render(
      <MemoryDataRouter initialEntries={[history].flat()}>
        <BrowserHistory />
        <AppRoutes />
      </MemoryDataRouter>
    );
    await screen.findByRole("navigation", { name: "Commissioner portal sections" });
    return {
      answers: routes,
      countOf: (path: string) => requests.filter((request) => request === path).length,
      user: userEvent.setup()
    };
  }

  const path = () => screen.getByLabelText("Path").textContent;
  const sidebar = () => screen.getByRole("navigation", { name: "Commissioner portal sections" });
  // Its name without the count after it.
  const itemName = (item: Element) => readText(item.querySelector("span")!);
  const sidebarItem = (name: string) =>
    within(sidebar())
      .getAllByRole("button")
      .find((item) => itemName(item) === name)!;
  const seasonGroup = (name: string) => within(sidebar()).findByRole("group", { name });
  const groupNames = () =>
    within(sidebar())
      .getAllByRole("group")
      .map((group) => group.firstElementChild?.textContent);
  const highlighted = () =>
    within(sidebar())
      .getAllByRole("button")
      .filter(
        (item) =>
          item.getAttribute("aria-current") === "page" &&
          item.getAttribute("aria-pressed") === "true" &&
          item.classList.contains("is-active")
      )
      .map(itemName);

  describe("the sidebar's season group", () => {
    it("lists the focus season's Manage season and Season rules under its name and highlights each on its page", async () => {
      const { countOf, user } = await renderPortal("/commissioner");

      const group = await seasonGroup("Friday Sealed");
      expect(within(group).getAllByRole("button").map(itemName)).toEqual([
        "Manage season",
        "Season rules"
      ]);
      expect(
        within(sidebar())
          .getAllByRole("button")
          .map(itemName)
      ).toEqual([
        "Dashboard",
        "Manage season",
        "Season rules",
        "Create a Season",
        "Upcoming Seasons",
        "Completed Seasons"
      ]);
      expect(sidebarItem("Completed Seasons").textContent).toBe("Completed Seasons Not built yet");
      expect(groupNames()).toEqual(["Friday Sealed", "Seasons"]);
      expect(highlighted()).toEqual(["Dashboard"]);

      await user.click(sidebarItem("Manage season"));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-1/manage"));
      expect(highlighted()).toEqual(["Manage season"]);
      // The item pressed stays in place while the page loads, so the keyboard focus isn't lost.
      expect(document.activeElement).toBe(sidebarItem("Manage season"));
      expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();

      await user.click(sidebarItem("Season rules"));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-1/rules"));
      expect(highlighted()).toEqual(["Season rules"]);
      expect(await screen.findByRole("heading", { name: "Friday Sealed rules" })).toBeTruthy();

      await user.click(sidebarItem("Upcoming Seasons"));
      await waitFor(() => expect(highlighted()).toEqual(["Upcoming Seasons"]));
      expect(groupNames()).toEqual(["Friday Sealed", "Seasons"]);
      expect(countOf(DASHBOARD)).toBe(1);
    });

    it.each([
      { heading: "Saturday Sealed", item: "Manage season", section: "manage" },
      { heading: "Saturday Sealed rules", item: "Season rules", section: "rules" }
    ])("names the season of an opened $section page from that page's own load", async ({ heading, item, section }) => {
      const season = deferredResponse();
      const { countOf } = await renderPortal(`/commissioner/seasons/season-2/${section}`, {
        "/api/v1/seasons/season-2": () => season.promise
      });
      expect(groupNames()).toEqual(["Seasons"]);

      await answerLate(season.answer, seasonEnvelope(saturday));

      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();
      expect(highlighted()).toEqual([item]);
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
      expect(countOf(DASHBOARD)).toBe(0);
    });

    it.each([
      { name: "a season that can't be loaded", season: serverError },
      {
        // The page shows this viewer no tools for it, and nothing else links there.
        name: "a season run by someone else",
        season: () => seasonEnvelope({ ...saturday, current_user_role: "member" })
      }
    ])("shows no group on the Manage page of $name, and the other items still work", async ({ season }) => {
      const { user } = await renderPortal("/commissioner/seasons/season-2/manage", {
        "/api/v1/seasons/season-2": season
      });

      await waitFor(() => expect(screen.queryByText("Loading season…")).toBeNull());
      expect(groupNames()).toEqual(["Seasons"]);
      await user.click(sidebarItem("Dashboard"));
      await waitFor(() => expect(path()).toBe("/commissioner"));
      expect(await seasonGroup("Friday Sealed")).toBeTruthy();
    });

    it("shows another season's own group on its pages and the focus season's elsewhere, from one dashboard answer", async () => {
      const { countOf, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf(friday, {
            seasons_needing_action: [{ id: "season-2", name: "Saturday Sealed", action: "archive" }]
          })
      });

      await user.click(await screen.findByRole("link", { name: "Saturday Sealed" }));
      const group = await seasonGroup("Saturday Sealed");
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);

      await user.click(within(group).getByRole("button", { name: "Season rules" }));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/rules"));
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
      expect(highlighted()).toEqual(["Season rules"]);

      await user.click(sidebarItem("Create a Season"));
      await waitFor(() => expect(groupNames()).toEqual(["Friday Sealed", "Seasons"]));
      expect(countOf(DASHBOARD)).toBe(1);
    });

    it.each(["/commissioner/create-season", "/commissioner/upcoming-seasons"])(
      "asks for the focus season once when the portal opens on %s",
      async (opened) => {
        const { countOf, user } = await renderPortal(opened);

        expect(await seasonGroup("Friday Sealed")).toBeTruthy();
        await user.click(sidebarItem("Create a Season"));
        await user.click(sidebarItem("Upcoming Seasons"));
        expect(groupNames()).toEqual(["Friday Sealed", "Seasons"]);
        expect(countOf(DASHBOARD)).toBe(1);
      }
    );

    it("shows no group, and no error of its own, when the focus season can't be loaded for Upcoming Seasons", async () => {
      const { answers, countOf, user } = await renderPortal("/commissioner/upcoming-seasons", {
        [DASHBOARD]: serverError
      });

      expect(await screen.findByRole("button", { name: "Expand upcoming season" })).toBeTruthy();
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(1));
      expect(groupNames()).toEqual(["Seasons"]);
      expect(screen.queryByRole("alert")).toBeNull();

      answers[DASHBOARD] = () => dashboardOf(friday);
      await user.click(sidebarItem("Create a Season"));
      expect(await seasonGroup("Friday Sealed")).toBeTruthy();
    });

    it("shows no group without a season in focus", async () => {
      await renderPortal("/commissioner", { [DASHBOARD]: () => commissionerDashboardResponse() });

      expect(await screen.findByText("No active season")).toBeTruthy();
      expect(groupNames()).toEqual(["Seasons"]);
    });

    it("keeps the group while the Dashboard loads again, drops it when that fails, and follows Try again", async () => {
      const { answers, countOf, user } = await renderPortal("/commissioner/upcoming-seasons");
      await seasonGroup("Friday Sealed");
      const reload = deferredResponse();
      answers[DASHBOARD] = () => reload.promise;

      await user.click(sidebarItem("Dashboard"));
      expect(await screen.findByText("Loading Commissioner dashboard…")).toBeTruthy();
      expect(groupNames()).toEqual(["Friday Sealed", "Seasons"]);
      // Nothing of the last answer's season loads before the new one arrives.
      expect(countOf("/api/v1/seasons/season-1/schedule")).toBe(0);

      await answerLate(reload.answer, serverError());
      expect(await screen.findByText("The Commissioner dashboard couldn't be loaded.")).toBeTruthy();
      expect(groupNames()).toEqual(["Seasons"]);

      answers[DASHBOARD] = () => dashboardOf(saturday);
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();
    });

    const MANAGE = "/commissioner/seasons/season-1/manage";

    async function cancelSeason(user: ReturnType<typeof userEvent.setup>) {
      await user.click(await screen.findByRole("button", { name: "Cancel season" }));
      await user.click(screen.getByRole("button", { name: "Continue" }));
      await user.click(screen.getByRole("button", { name: "Cancel and delete season" }));
    }

    it.each([
      { page: "its Manage page", path: MANAGE },
      { page: "Upcoming Seasons", path: "/commissioner/upcoming-seasons" }
    ])("moves to the next focus season after the focus season is canceled on $page", async ({ path: opened }) => {
      const scheduled = { ...friday, lifecycle_phase: "scheduled", status: "scheduled" };
      const next = deferredResponse();
      const { answers, user } = await renderPortal(opened, {
        [DASHBOARD]: () => dashboardOf(scheduled, { focus: "upcoming" }),
        [UPCOMING]: () => upcomingListResponse([seasonDetail(scheduled)]),
        "/api/v1/seasons/season-1": () => seasonEnvelope(scheduled),
        "/api/v1/seasons/season-1/cancel": () => new Response(null, { status: 204 })
      });
      await seasonGroup("Friday Sealed");
      answers[DASHBOARD] = () => next.promise;
      if (opened !== MANAGE) {
        await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      }

      await cancelSeason(user);

      expect(await screen.findByText("Upcoming season canceled.")).toBeTruthy();
      // No links to a season that is gone while the next one loads.
      expect(groupNames()).toEqual(["Seasons"]);
      await answerLate(next.answer, dashboardOf(saturday));
      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();
      expect(screen.getByText("Upcoming season canceled.")).toBeTruthy();
      expect(path()).toBe(opened === MANAGE ? "/commissioner" : opened);
    });

    it("moves the focus to the Dashboard after a cancel on Manage season, and asks nothing more of that season", async () => {
      const next = deferredResponse();
      const { answers, countOf, user } = await renderPortal(MANAGE, {
        "/api/v1/seasons/season-1/cancel": () => new Response(null, { status: 204 })
      });
      await seasonGroup("Friday Sealed");
      answers[DASHBOARD] = () => next.promise;
      const asked = () =>
        ["", "/schedule", "/standings", "/playoffs", "/participants"].map((part) => countOf(`/api/v1/seasons/season-1${part}`));

      await cancelSeason(user);
      expect(await screen.findByText("Current season canceled.")).toBeTruthy();
      const before = asked();
      expect(screen.queryByRole("dialog")).toBeNull();
      // Loading or loaded, the Dashboard's section is the same element.
      await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Commissioner Dashboard"));

      await answerLate(next.answer, dashboardOf(saturday));
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(document.activeElement).toBe(screen.getByRole("region", { name: "Commissioner Dashboard" }));
      expect(asked()).toEqual(before);
    });

    it("shows the load error beside the success message when the dashboard can't load after a cancel", async () => {
      const { answers, user } = await renderPortal(MANAGE, {
        [DASHBOARD]: serverError,
        "/api/v1/seasons/season-1/cancel": () => new Response(null, { status: 204 })
      });

      await cancelSeason(user);
      expect(await screen.findByText("The Commissioner dashboard couldn't be loaded.")).toBeTruthy();
      expect(screen.getByText("Current season canceled.")).toBeTruthy();
      expect(screen.queryByText(/could not be canceled/)).toBeNull();

      answers[DASHBOARD] = () => commissionerDashboardResponse();
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByText("No active season")).toBeTruthy();
      expect(screen.getByText("Current season canceled.")).toBeTruthy();
    });

    it.each([
      { order: "after", staleFirst: false },
      { order: "before", staleFirst: true }
    ])("drops a first dashboard answer that arrives $order the one asked for after a cancel", async ({ staleFirst }) => {
      const scheduled = { ...friday, lifecycle_phase: "scheduled", status: "scheduled" };
      const stale = deferredResponse();
      const fresh = deferredResponse();
      const { answers, countOf, user } = await renderPortal("/commissioner/upcoming-seasons", {
        [DASHBOARD]: () => stale.promise,
        [UPCOMING]: () => upcomingListResponse([seasonDetail(scheduled)]),
        "/api/v1/seasons/season-1/cancel": () => new Response(null, { status: 204 })
      });
      await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      expect(countOf(DASHBOARD)).toBe(1);
      answers[DASHBOARD] = () => fresh.promise;

      await cancelSeason(user);

      expect(await screen.findByText("Upcoming season canceled.")).toBeTruthy();
      expect(countOf(DASHBOARD)).toBe(2);
      const sendStale = () => answerLate(stale.answer, dashboardOf(scheduled, { focus: "upcoming" }));
      if (staleFirst) {
        await sendStale();
        expect(groupNames()).toEqual(["Seasons"]);
      }
      await answerLate(fresh.answer, dashboardOf(saturday));
      if (!staleFirst) {
        await sendStale();
      }

      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
      expect(countOf(DASHBOARD)).toBe(2);
      await user.click(sidebarItem("Manage season"));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
    });

    it("drops the Dashboard's own reload when it answers after the viewer left and a season changed", async () => {
      const stale = deferredResponse();
      const { answers, countOf, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf(friday, {
            seasons_needing_action: [{ id: "season-3", name: "Spring Sealed", action: "finish_catch_up" }]
          }),
        "/api/v1/seasons/season-1/settings": () => seasonEnvelope(friday),
        "/api/v1/seasons/season-3/catch-up": () => jsonResponse({ missing_results: [], missing_weekly_adds: [] }),
        "/api/v1/seasons/season-3/catch-up/finish": () => seasonEnvelope({ ...friday, id: "season-3" })
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up for Spring Sealed" }));
      answers[DASHBOARD] = () => stale.promise;
      await confirmStep(user, "Finish catch-up");
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(2));

      answers[DASHBOARD] = () => dashboardOf(saturday);
      await user.click(sidebarItem("Manage season"));
      await user.click(await screen.findByRole("button", { name: "Save settings" }));
      await confirmStep(user, "Save settings");
      expect(await screen.findByText("Season settings saved.")).toBeTruthy();
      await user.click(sidebarItem("Upcoming Seasons"));
      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();

      await answerLate(stale.answer, dashboardOf(friday));

      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
    });

    async function leaveAndComeBack(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(path()).toBe("/commissioner/create-season"));
      await user.click(screen.getByRole("button", { name: "Browser Forward" }));
      await waitFor(() => expect(path()).toBe("/commissioner"));
    }

    it.each([
      { load: "loaded", returned: null },
      { load: "failed to load", returned: serverError }
    ])("loads the Dashboard again when a cancel finishes after the viewer went Back to it, and it $load", async ({ returned }) => {
      const scheduled = { ...friday, lifecycle_phase: "scheduled", status: "scheduled" };
      const canceled = deferredResponse();
      const { answers, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () => dashboardOf(scheduled, { focus: "upcoming" }),
        "/api/v1/seasons/season-1": () => seasonEnvelope(scheduled),
        "/api/v1/seasons/season-1/cancel": () => canceled.promise
      });
      await seasonGroup("Friday Sealed");
      await user.click(sidebarItem("Manage season"));
      await cancelSeason(user);
      answers[DASHBOARD] = returned ?? answers[DASHBOARD];
      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(path()).toBe("/commissioner"));
      expect(
        await (returned
          ? screen.findByText("The Commissioner dashboard couldn't be loaded.")
          : screen.findByRole("heading", { name: "Friday Sealed" }))
      ).toBeTruthy();
      const next = deferredResponse();
      answers[DASHBOARD] = () => next.promise;

      await answerLate(canceled.answer, new Response(null, { status: 204 }));

      // The answer shown or kept is the canceled season's, so it goes at once.
      expect(await screen.findByText("Loading Commissioner dashboard…")).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Friday Sealed" })).toBeNull();
      expect(groupNames()).toEqual(["Seasons"]);
      await answerLate(next.answer, dashboardOf(saturday));
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(screen.queryByText("The Commissioner dashboard couldn't be loaded.")).toBeNull();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
    });

    // Two seasons that can both be canceled, the second in focus once the first is gone.
    const scheduledFriday = { ...friday, lifecycle_phase: "scheduled", status: "scheduled" };
    const scheduledSaturday = { ...saturday, lifecycle_phase: "scheduled", status: "scheduled" };

    it("keeps an open match edit on the season in focus when another season's cancel finishes after Back", async () => {
      const canceled = deferredResponse();
      const { answers, countOf, user } = await renderPortal(["/commissioner", MANAGE], {
        [DASHBOARD]: () => dashboardOf(scheduledFriday, { focus: "upcoming" }),
        "/api/v1/seasons/season-1": () => seasonEnvelope(scheduledFriday),
        "/api/v1/seasons/season-1/cancel": () => canceled.promise,
        "/api/v1/seasons/season-2/schedule": () => scheduleEnvelope({ season_id: "season-2" }, "2099-07-11", "2099-07-18"),
        "/api/v1/seasons/season-2/standings": () => standingsResponse()
      });
      await seasonGroup("Friday Sealed");
      await cancelSeason(user);
      // The server canceled Friday Sealed before it answered, so the page that came back has Saturday Sealed in focus.
      answers[DASHBOARD] = () => dashboardOf(saturday);
      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      const schedule = await editMatchToWeekThree(user);
      const loads = countOf(DASHBOARD);

      await answerLate(canceled.answer, new Response(null, { status: 204 }));

      // Asked for again in place.
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(loads + 1));
      expect(screen.getByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      await expectEditKept(user, schedule);
      expect(countOf("/api/v1/seasons/season-1/cancel")).toBe(1);
      expect(countOf("/api/v1/seasons/season-2/cancel")).toBe(0);
    });

    it.each([
      { page: "its Manage page", path: "/commissioner/seasons/season-2/manage" },
      { page: "Upcoming Seasons", path: "/commissioner/upcoming-seasons" }
    ])("keeps another season's open cancel confirmation on $page when a late cancel finishes, and cancels only that season", async ({ path: opened }) => {
      const canceled = deferredResponse();
      const { answers, countOf, user } = await renderPortal([opened, MANAGE], {
        [DASHBOARD]: () => dashboardOf(scheduledFriday, { focus: "upcoming" }),
        [UPCOMING]: () => upcomingListResponse([seasonDetail(scheduledSaturday)]),
        "/api/v1/seasons/season-1": () => seasonEnvelope(scheduledFriday),
        "/api/v1/seasons/season-1/cancel": () => canceled.promise,
        "/api/v1/seasons/season-2": () => seasonEnvelope(scheduledSaturday),
        "/api/v1/seasons/season-2/cancel": () => new Response(null, { status: 204 })
      });
      await cancelSeason(user);
      await waitFor(() => expect(countOf("/api/v1/seasons/season-1/cancel")).toBe(1));
      answers[DASHBOARD] = () => dashboardOf(scheduledSaturday, { focus: "upcoming" });
      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(path()).toBe(opened));
      if (opened.endsWith("upcoming-seasons")) {
        await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      }
      await user.click(await screen.findByRole("button", { name: "Cancel season" }));
      const dialog = screen.getByRole("dialog", { name: "Cancel Upcoming Season" });

      await answerLate(canceled.answer, new Response(null, { status: 204 }));

      expect(path()).toBe(opened);
      expect(dialog.isConnected).toBe(true);
      expect(within(dialog).getByText(/delete Saturday Sealed/)).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "Continue" }));
      await user.click(screen.getByRole("button", { name: "Cancel and delete season" }));
      await waitFor(() => expect(countOf("/api/v1/seasons/season-2/cancel")).toBe(1));
      expect(countOf("/api/v1/seasons/season-1/cancel")).toBe(1);
    });

    it("drops the canceled season's Dashboard at once when its cancel on Upcoming Seasons finishes after Back", async () => {
      const canceled = deferredResponse();
      const next = deferredResponse();
      const { answers, countOf, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () => dashboardOf(scheduledFriday, { focus: "upcoming" }),
        [UPCOMING]: () => upcomingListResponse([seasonDetail(scheduledFriday)]),
        "/api/v1/seasons/season-1/cancel": () => canceled.promise
      });
      await seasonGroup("Friday Sealed");
      await user.click(sidebarItem("Upcoming Seasons"));
      await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      await cancelSeason(user);
      await waitFor(() => expect(countOf("/api/v1/seasons/season-1/cancel")).toBe(1));
      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(path()).toBe("/commissioner"));
      expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
      answers[DASHBOARD] = () => next.promise;

      await answerLate(canceled.answer, new Response(null, { status: 204 }));

      // Nothing of the deleted season is offered while the next answer is on its way, or once it fails.
      const expectNothingOfFriday = () => {
        expect(screen.queryByRole("heading", { name: "Friday Sealed" })).toBeNull();
        for (const name of ["Open season", "Edit rules", "Manage season"]) {
          expect(screen.queryByRole("button", { name })).toBeNull();
        }
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(groupNames()).toEqual(["Seasons"]);
      };
      expect(await screen.findByText("Loading Commissioner dashboard…")).toBeTruthy();
      expectNothingOfFriday();
      await answerLate(next.answer, serverError());
      expect(await screen.findByText("The Commissioner dashboard couldn't be loaded.")).toBeTruthy();
      expectNothingOfFriday();

      answers[DASHBOARD] = () => dashboardOf(scheduledSaturday, { focus: "upcoming" });
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      await user.click(sidebarItem("Manage season"));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
      expect(countOf("/api/v1/seasons/season-1/cancel")).toBe(1);
      expect(countOf("/api/v1/seasons/season-2/cancel")).toBe(0);
    });

    it("drops the Dashboard's own reload when it answers after its season was canceled", async () => {
      const stale = deferredResponse();
      const { answers, countOf, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf(scheduledFriday, {
            focus: "upcoming",
            seasons_needing_action: [{ id: "season-3", name: "Spring Sealed", action: "finish_catch_up" }]
          }),
        "/api/v1/seasons/season-1": () => seasonEnvelope(scheduledFriday),
        "/api/v1/seasons/season-1/cancel": () => new Response(null, { status: 204 }),
        "/api/v1/seasons/season-3/catch-up": () => jsonResponse({ missing_results: [], missing_weekly_adds: [] }),
        "/api/v1/seasons/season-3/catch-up/finish": () => seasonEnvelope({ ...friday, id: "season-3" })
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up for Spring Sealed" }));
      answers[DASHBOARD] = () => stale.promise;
      await confirmStep(user, "Finish catch-up");
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(2));
      answers[DASHBOARD] = () => dashboardOf(scheduledSaturday, { focus: "upcoming" });
      await user.click(sidebarItem("Manage season"));
      await cancelSeason(user);
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();

      await answerLate(stale.answer, dashboardOf(scheduledFriday, { focus: "upcoming" }));

      expect(screen.getByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
      await user.click(within(screen.getByRole("region", { name: "Saturday Sealed" })).getByRole("button", { name: "Manage season" }));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
    });

    it("keeps a newer answer when an older load of the Dashboard fails after it", async () => {
      const finished = deferredResponse();
      const older = deferredResponse();
      const { answers, countOf, user } = await renderPortal(["/commissioner/create-season", "/commissioner"], {
        [DASHBOARD]: () =>
          dashboardOf(friday, {
            seasons_needing_action: [{ id: "season-2", name: "Saturday Sealed", action: "finish_catch_up" }]
          }),
        "/api/v1/seasons/season-2/catch-up": () => jsonResponse({ missing_results: [], missing_weekly_adds: [] }),
        "/api/v1/seasons/season-2/catch-up/finish": () => finished.promise
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up for Saturday Sealed" }));
      await confirmStep(user, "Finish catch-up");
      answers[DASHBOARD] = () => older.promise;
      await leaveAndComeBack(user);
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(2));
      answers[DASHBOARD] = () => dashboardOf(saturday);
      await answerLate(finished.answer, seasonEnvelope(saturday));
      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();

      await answerLate(older.answer, serverError());

      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
    });

    it("keeps the next season in focus when a canceled one's catch-up finishes late", async () => {
      const finished = deferredResponse();
      const catchUp = { ...friday, in_catch_up: true };
      const { answers, countOf, user } = await renderPortal(["/commissioner/create-season", "/commissioner"], {
        [DASHBOARD]: () => dashboardOf(catchUp),
        "/api/v1/seasons/season-1/cancel": () => new Response(null, { status: 204 }),
        "/api/v1/seasons/season-1/catch-up": () => jsonResponse({ missing_results: [], missing_weekly_adds: [] }),
        "/api/v1/seasons/season-1/catch-up/finish": () => finished.promise
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up" }));
      await confirmStep(user, "Finish catch-up");
      await waitFor(() => expect(countOf("/api/v1/seasons/season-1/catch-up/finish")).toBe(1));
      await leaveAndComeBack(user);
      await screen.findByRole("heading", { name: "Friday Sealed" });
      answers[DASHBOARD] = () => dashboardOf(saturday);
      await user.click(sidebarItem("Manage season"));
      await cancelSeason(user);
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();

      await answerLate(finished.answer, seasonEnvelope(friday));

      expect(screen.getByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
    });

    it("shows no group for a canceled season when Back returns to its Manage page", async () => {
      const scheduled = { ...friday, lifecycle_phase: "scheduled", status: "scheduled" };
      const { answers, user } = await renderPortal("/commissioner/seasons/season-1/manage", {
        "/api/v1/seasons/season-1": () => seasonEnvelope(scheduled),
        [DASHBOARD]: () => dashboardOf(scheduled, { focus: "upcoming" }),
        [UPCOMING]: () => upcomingListResponse([seasonDetail(scheduled)]),
        "/api/v1/seasons/season-1/cancel": () => new Response(null, { status: 204 })
      });
      await seasonGroup("Friday Sealed");
      await user.click(sidebarItem("Upcoming Seasons"));
      await user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      answers[DASHBOARD] = () => dashboardOf(saturday);
      answers["/api/v1/seasons/season-1"] = () =>
        jsonResponse({ error: { code: "season_not_found", message: "Season not found." } }, { status: 404 });
      await cancelSeason(user);
      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Browser Back" }));

      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-1/manage"));
      expect(groupNames()).toEqual(["Seasons"]);
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(groupNames()).toEqual(["Seasons"]);
    });

    it("keeps a season's group in place while its other page loads", async () => {
      const rules = deferredResponse();
      const { answers, countOf, user } = await renderPortal("/commissioner/seasons/season-2/manage");
      const group = await seasonGroup("Saturday Sealed");
      answers["/api/v1/seasons/season-2"] = () => rules.promise;

      await user.click(sidebarItem("Season rules"));

      expect(await screen.findByText("Loading season rules…")).toBeTruthy();
      expect(within(sidebar()).getByRole("group", { name: "Saturday Sealed" })).toBe(group);
      expect(document.activeElement).toBe(sidebarItem("Season rules"));
      await answerLate(rules.answer, seasonEnvelope(saturday));
      expect(within(sidebar()).getByRole("group", { name: "Saturday Sealed" })).toBe(group);
      expect(countOf(DASHBOARD)).toBe(0);
    });

    it("moves with the focus when a listed season's catch-up is finished", async () => {
      const { answers, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf(friday, {
            seasons_needing_action: [{ id: "season-2", name: "Saturday Sealed", action: "finish_catch_up" }]
          }),
        "/api/v1/seasons/season-2/catch-up": () => jsonResponse({ missing_results: [], missing_weekly_adds: [] }),
        "/api/v1/seasons/season-2/catch-up/finish": () => seasonEnvelope(saturday)
      });
      await seasonGroup("Friday Sealed");
      answers[DASHBOARD] = () => dashboardOf(saturday);

      await user.click(await screen.findByRole("button", { name: "Finish catch-up for Saturday Sealed" }));
      await confirmStep(user, "Finish catch-up");

      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
    });

    const noneMissing = () => jsonResponse({ missing_results: [], missing_weekly_adds: [] });

    it("moves to the next focus season when the focused season's catch-up is finished", async () => {
      // Both seasons are past their end dates and in catch-up; Friday Sealed started later, so it is the focus.
      const { answers, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf(
            { ...friday, in_catch_up: true },
            { seasons_needing_action: [{ id: "season-2", name: "Saturday Sealed", action: "finish_catch_up" }] }
          ),
        "/api/v1/seasons/season-1/catch-up": noneMissing,
        "/api/v1/seasons/season-1/catch-up/finish": () => seasonEnvelope(friday)
      });
      await seasonGroup("Friday Sealed");
      // Friday Sealed is completed and waits for Archive; Saturday Sealed is the only season left in catch-up.
      answers[DASHBOARD] = () =>
        dashboardOf(
          { ...saturday, in_catch_up: true },
          { seasons_needing_action: [{ id: "season-1", name: "Friday Sealed", action: "archive" }] }
        );

      await user.click(await screen.findByRole("button", { name: "Finish catch-up" }));
      await confirmStep(user, "Finish catch-up");

      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
      const list = screen.getByRole("region", { name: "Other seasons that need you" });
      expect(within(list).getByRole("button", { name: "Archive Friday Sealed" })).toBeTruthy();
      await user.click(sidebarItem("Manage season"));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
    });

    it("drops a Dashboard load from before the focused season's catch-up finished when it answers last", async () => {
      const finished = deferredResponse();
      const before = deferredResponse();
      const catchUp = { ...friday, in_catch_up: true };
      const { answers, countOf, user } = await renderPortal(["/commissioner/create-season", "/commissioner"], {
        [DASHBOARD]: () => dashboardOf(catchUp),
        "/api/v1/seasons/season-1/catch-up": noneMissing,
        "/api/v1/seasons/season-1/catch-up/finish": () => finished.promise
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up" }));
      await confirmStep(user, "Finish catch-up");
      answers[DASHBOARD] = () => before.promise;
      await leaveAndComeBack(user);
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(2));
      answers[DASHBOARD] = () => dashboardOf(friday);
      await answerLate(finished.answer, seasonEnvelope(friday));

      await answerLate(before.answer, dashboardOf(catchUp));

      expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Finish catch-up" })).toBeNull();
      expect(countOf(DASHBOARD)).toBe(3);
    });

    it("drops a Dashboard load from before the focused season's catch-up finished that answers before the next one", async () => {
      const finished = deferredResponse();
      const before = deferredResponse();
      const after = deferredResponse();
      const catchUp = { ...friday, in_catch_up: true };
      const { answers, countOf, user } = await renderPortal(["/commissioner/create-season", "/commissioner"], {
        [DASHBOARD]: () => dashboardOf(catchUp),
        "/api/v1/seasons/season-1/catch-up": noneMissing,
        "/api/v1/seasons/season-1/catch-up/finish": () => finished.promise
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up" }));
      await confirmStep(user, "Finish catch-up");
      answers[DASHBOARD] = () => before.promise;
      await leaveAndComeBack(user);
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(2));
      answers[DASHBOARD] = () => after.promise;
      await answerLate(finished.answer, seasonEnvelope(friday));
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(3));

      await answerLate(before.answer, dashboardOf(catchUp));

      // Retired: the page that came back waits for the request the finish made, not for this one.
      expect(screen.getByText("Loading Commissioner dashboard…")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Finish catch-up" })).toBeNull();
      await answerLate(after.answer, dashboardOf(friday));
      expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Finish catch-up" })).toBeNull();
    });

    it("offers Try again, and no step for the finished season, when the Dashboard can't load after a catch-up finished behind it", async () => {
      const FINISH = "/api/v1/seasons/season-1/catch-up/finish";
      const finished = deferredResponse();
      const before = deferredResponse();
      // Both seasons are past their end dates and in catch-up; Friday Sealed started later, so it is the focus.
      const bothInCatchUp = () =>
        dashboardOf(
          { ...friday, in_catch_up: true },
          { seasons_needing_action: [{ id: "season-2", name: "Saturday Sealed", action: "finish_catch_up" }] }
        );
      const { answers, countOf, user } = await renderPortal(["/commissioner/create-season", "/commissioner"], {
        [DASHBOARD]: bothInCatchUp,
        "/api/v1/seasons/season-1/catch-up": noneMissing,
        [FINISH]: () => finished.promise
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up" }));
      await confirmStep(user, "Finish catch-up");
      answers[DASHBOARD] = () => before.promise;
      await leaveAndComeBack(user);
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(2));
      answers[DASHBOARD] = serverError;

      await answerLate(finished.answer, seasonEnvelope({ ...friday, lifecycle_phase: "completed", status: "completed" }));

      // The page that came back still waits for its own load, which the finish made out of date: the failure counts.
      expect(await screen.findByText("The Commissioner dashboard couldn't be loaded.")).toBeTruthy();
      expect(screen.queryByText("Loading Commissioner dashboard…")).toBeNull();
      expect(screen.queryByRole("button", { name: /^Finish catch-up/ })).toBeNull();
      expect(groupNames()).toEqual(["Seasons"]);
      answers[DASHBOARD] = () =>
        dashboardOf(
          { ...saturday, in_catch_up: true },
          { seasons_needing_action: [{ id: "season-1", name: "Friday Sealed", action: "archive" }] }
        );
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      await answerLate(before.answer, bothInCatchUp());
      expect(screen.getByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
      await user.click(sidebarItem("Manage season"));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
      expect(countOf(FINISH)).toBe(1);
    });

    it("keeps a Dashboard load error when an older load answers after it", async () => {
      const older = deferredResponse();
      const { answers, user } = await renderPortal("/commissioner/upcoming-seasons", {
        [DASHBOARD]: () => older.promise
      });
      answers[DASHBOARD] = serverError;
      await user.click(sidebarItem("Dashboard"));
      expect(await screen.findByText("The Commissioner dashboard couldn't be loaded.")).toBeTruthy();

      await answerLate(older.answer, dashboardOf(friday));

      expect(screen.getByText("The Commissioner dashboard couldn't be loaded.")).toBeTruthy();
      expect(groupNames()).toEqual(["Seasons"]);
      answers[DASHBOARD] = () => dashboardOf(saturday);
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("heading", { name: "Saturday Sealed" })).toBeTruthy();
      expect(groupNames()).toEqual(["Saturday Sealed", "Seasons"]);
    });

    it("names the focus season from an older Dashboard load that answers after the sidebar's own request failed", async () => {
      const older = deferredResponse();
      const { answers, countOf, user } = await renderPortal("/commissioner", { [DASHBOARD]: () => older.promise });
      answers[DASHBOARD] = serverError;
      await user.click(sidebarItem("Create a Season"));
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(2));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      await answerLate(older.answer, dashboardOf(friday));

      expect(await seasonGroup("Friday Sealed")).toBeTruthy();
    });

    const PUBLISH = "/api/v1/seasons/season-1/schedule/publish";
    const publishedSchedule = () => scheduleEnvelope({}, "2099-07-11", "2099-07-18");

    // Publishes the draft, then goes Back and Forward while the publish's answer is held. The server commits before it
    // answers, so the page that comes back can already load the published schedule.
    async function publishThenLeaveAndComeBack({ isPublishedOnReturn }: { isPublishedOnReturn: boolean }) {
      const publish = deferredResponse();
      let isPublished = false;
      const portal = await renderPortal(["/commissioner/create-season", "/commissioner"], {
        "/api/v1/seasons/season-1/schedule": () =>
          isPublished
            ? publishedSchedule()
            : jsonResponse({ error: { code: "schedule_not_found", message: "Schedule not found." } }, { status: 404 }),
        "/api/v1/seasons/season-1/schedule/draft/validation": () =>
          jsonResponse({ validation: { is_valid: true, blockers: [], expected_rounds: 3, expected_pairings: 6 } }),
        [PUBLISH]: () => publish.promise,
        "/api/v1/seasons/season-1/standings": () => standingsResponse()
      });
      const schedule = await screen.findByLabelText("Current season schedule");
      await portal.user.click(await within(schedule).findByRole("button", { name: "Publish schedule" }));
      await confirmStep(portal.user, "Publish schedule");
      await waitFor(() => expect(portal.countOf(PUBLISH)).toBe(1));
      isPublished = isPublishedOnReturn;
      await leaveAndComeBack(portal.user);
      return {
        ...portal,
        answerPublish: async () => {
          isPublished = true;
          await answerLate(publish.answer, publishedSchedule());
        },
        returned: await screen.findByLabelText("Current season schedule")
      };
    }

    it("shows the published schedule when a publish finishes after the viewer left the Dashboard and came back", async () => {
      const { answerPublish, countOf, returned } = await publishThenLeaveAndComeBack({ isPublishedOnReturn: false });
      // The page that came back loads the draft, still unpublished.
      expect(await within(returned).findByRole("button", { name: "Publish schedule" })).toBeTruthy();
      expect(await screen.findByLabelText("Members")).toBeTruthy();

      await answerPublish();

      const shown = await screen.findByLabelText("Current season schedule");
      expect(await within(shown).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
      expect(within(shown).queryByRole("button", { name: "Publish schedule" })).toBeNull();
      expect(screen.queryByLabelText("Members")).toBeNull();
      expect(countOf(PUBLISH)).toBe(1);
    });

    it("starts no second publish from the page that came back while the first one runs", async () => {
      const { answerPublish, countOf, returned, user } = await publishThenLeaveAndComeBack({ isPublishedOnReturn: false });
      const publish = await within(returned).findByRole("button", { name: "Publish schedule" });

      await user.click(publish);

      expect(screen.queryByRole("dialog", { name: "Publish schedule" })).toBeNull();
      expect(countOf(PUBLISH)).toBe(1);
      await answerPublish();
      expect(await within(screen.getByLabelText("Current season schedule")).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
      expect(countOf(PUBLISH)).toBe(1);
    });

    it("keeps an open match edit when a publish finishes after the page came back with the published schedule", async () => {
      const { answerPublish, countOf, returned, user } = await publishThenLeaveAndComeBack({ isPublishedOnReturn: true });
      expect(await within(returned).findByText(weekShown("Week 1 of 3"))).toBeTruthy();
      await user.click(within(returned).getByRole("button", { name: "Next week" }));
      await user.click(within(returned).getByRole("button", { name: "Edit match Commissioner vs Ember Mage" }));
      await user.selectOptions(within(returned).getByLabelText("Match week"), "3");

      await answerPublish();

      const schedule = screen.getByLabelText("Current season schedule");
      expect(schedule).toBe(returned);
      expect((within(schedule).getByLabelText("Match week") as HTMLSelectElement).value).toBe("3");
      await user.click(sidebarItem("Create a Season"));
      await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
      expect(path()).toBe("/commissioner");
      expect((within(schedule).getByLabelText("Match week") as HTMLSelectElement).value).toBe("3");
      expect(countOf(PUBLISH)).toBe(1);
    });

    // Friday Sealed's future Week 2 match, moved to Week 3 and not saved.
    async function editMatchToWeekThree(user: ReturnType<typeof userEvent.setup>) {
      const schedule = await screen.findByLabelText("Current season schedule");
      await within(schedule).findByText(weekShown("Week 1 of 3"));
      await user.click(within(schedule).getByRole("button", { name: "Next week" }));
      await user.click(within(schedule).getByRole("button", { name: "Edit match Commissioner vs Ember Mage" }));
      await user.selectOptions(within(schedule).getByLabelText("Match week"), "3");
      return schedule;
    }

    async function expectEditKept(user: ReturnType<typeof userEvent.setup>, schedule: HTMLElement) {
      expect(screen.getByLabelText("Current season schedule")).toBe(schedule);
      expect((within(schedule).getByLabelText("Match week") as HTMLSelectElement).value).toBe("3");
      await user.click(sidebarItem("Create a Season"));
      await user.click(within(await findLeaveDialog()).getByRole("button", { name: "Stay" }));
      expect(path()).toBe("/commissioner");
      expect((within(schedule).getByLabelText("Match week") as HTMLSelectElement).value).toBe("3");
    }

    const withPublishedSchedule = {
      "/api/v1/seasons/season-1/schedule": publishedSchedule,
      "/api/v1/seasons/season-1/standings": () => standingsResponse()
    };

    it("keeps an open match edit, and offers Try again, when the Dashboard can't load after another season's catch-up finished", async () => {
      const FINISH = "/api/v1/seasons/season-3/catch-up/finish";
      const { answers, countOf, user } = await renderPortal("/commissioner", {
        ...withPublishedSchedule,
        [DASHBOARD]: () =>
          dashboardOf(friday, {
            seasons_needing_action: [{ id: "season-3", name: "Spring Sealed", action: "finish_catch_up" }]
          }),
        "/api/v1/seasons/season-3/catch-up": noneMissing,
        [FINISH]: () => seasonEnvelope({ ...friday, id: "season-3", name: "Spring Sealed" })
      });
      const schedule = await editMatchToWeekThree(user);
      answers[DASHBOARD] = serverError;

      await user.click(screen.getByRole("button", { name: "Finish catch-up for Spring Sealed" }));
      await confirmStep(user, "Finish catch-up");

      expect(await screen.findByText("The Commissioner dashboard couldn't be loaded.")).toBeTruthy();
      expect(screen.getByLabelText("Current season schedule")).toBe(schedule);
      expect((within(schedule).getByLabelText("Match week") as HTMLSelectElement).value).toBe("3");
      // Nothing the answer from before the finish would offer.
      expect(screen.queryByRole("button", { name: /^Finish catch-up/ })).toBeNull();
      expect(groupNames()).toEqual(["Seasons"]);
      answers[DASHBOARD] = () => dashboardOf(friday);
      const loadError = screen.getByText("The Commissioner dashboard couldn't be loaded.").parentElement as HTMLElement;
      await user.click(within(loadError).getByRole("button", { name: "Try again" }));
      expect(await seasonGroup("Friday Sealed")).toBeTruthy();
      expect(screen.queryByText("The Commissioner dashboard couldn't be loaded.")).toBeNull();
      await expectEditKept(user, schedule);
      expect(countOf(FINISH)).toBe(1);
    });

    it("keeps an open match edit when an archive started on the Manage page finishes after Back to the Dashboard", async () => {
      const ARCHIVE = "/api/v1/seasons/season-1/archive";
      const archived = deferredResponse();
      const { answers, countOf, user } = await renderPortal("/commissioner", {
        ...withPublishedSchedule,
        "/api/v1/seasons/season-1": () => seasonEnvelope({ ...friday, can_archive: true }),
        [ARCHIVE]: () => archived.promise
      });
      await seasonGroup("Friday Sealed");
      await user.click(sidebarItem("Manage season"));
      await user.click(await screen.findByRole("button", { name: "Archive" }));
      await confirmStep(user, "Archive season");
      await waitFor(() => expect(countOf(ARCHIVE)).toBe(1));
      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(path()).toBe("/commissioner"));
      const schedule = await editMatchToWeekThree(user);
      const loads = countOf(DASHBOARD);
      // The same season under a new name, so the answer asked for again shows it was applied.
      answers[DASHBOARD] = () => dashboardOf({ ...friday, name: "Friday Sealed League" });

      await answerLate(archived.answer, seasonEnvelope({ ...friday, status: "archived" }));

      // Asked for again in place.
      await waitFor(() => expect(countOf(DASHBOARD)).toBe(loads + 1));
      expect(await seasonGroup("Friday Sealed League")).toBeTruthy();
      await expectEditKept(user, schedule);
    });

    it("ends the finish step at once while the dashboard asked for again is still on its way", async () => {
      const refreshed = deferredResponse();
      const { answers, user } = await renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf(friday, {
            seasons_needing_action: [{ id: "season-3", name: "Spring Sealed", action: "finish_catch_up" }]
          }),
        "/api/v1/seasons/season-3/catch-up": noneMissing,
        "/api/v1/seasons/season-3/catch-up/finish": () => seasonEnvelope({ ...friday, id: "season-3", name: "Spring Sealed" })
      });
      await user.click(await screen.findByRole("button", { name: "Finish catch-up for Spring Sealed" }));
      answers[DASHBOARD] = () => refreshed.promise;

      await confirmStep(user, "Finish catch-up");

      expect(await screen.findByText("Catch-up finished.")).toBeTruthy();
      expect(screen.queryByRole("dialog", { name: "Finish catch-up" })).toBeNull();
      // The finished season leaves the list at once.
      expect(screen.queryByRole("button", { name: "Finish catch-up for Spring Sealed" })).toBeNull();
      await answerLate(refreshed.answer, dashboardOf(friday));
      expect(screen.queryByRole("button", { name: /^Finish catch-up/ })).toBeNull();
    });

    it.each([
      { button: "Archive", change: "archived", confirm: "Archive season", done: "Season archived." },
      { button: "Save settings", change: "given new settings", confirm: "Save settings", done: "Season settings saved." }
    ])("asks for the focus season again after a season is $change on its Manage page", async ({ button, confirm, done }) => {
      const { answers, countOf, user } = await renderPortal("/commissioner", {
        "/api/v1/seasons/season-1": () => seasonEnvelope({ ...friday, can_archive: true }),
        "/api/v1/seasons/season-1/archive": () => seasonEnvelope({ ...friday, status: "archived" }),
        "/api/v1/seasons/season-1/settings": () => seasonEnvelope(friday)
      });
      await seasonGroup("Friday Sealed");
      await user.click(sidebarItem("Manage season"));
      answers[DASHBOARD] = () => dashboardOf(saturday);

      await user.click(await screen.findByRole("button", { name: button }));
      await confirmStep(user, confirm);
      expect(await screen.findByText(done)).toBeTruthy();
      // This page's season stays named here, with no request for it.
      expect(groupNames()).toEqual(["Friday Sealed", "Seasons"]);
      expect(countOf(DASHBOARD)).toBe(1);

      await user.click(sidebarItem("Upcoming Seasons"));
      expect(await seasonGroup("Saturday Sealed")).toBeTruthy();
    });

    it("names a season published from Create a Season once it is in focus", async () => {
      const scheduled = { ...friday, lifecycle_phase: "scheduled", status: "scheduled" };
      const { answers, user } = await renderPortal("/commissioner/create-season", {
        [DASHBOARD]: () => dashboardOf(saturday),
        "/api/v1/seasons/defaults/create": () => createSeasonDefaultsResponse(),
        "/api/v1/seasons/drafts": () => draftListResponse([seasonDetail()]),
        "/api/v1/seasons/season-1/settings": () => seasonEnvelope(),
        "/api/v1/seasons/season-1/publish": () => seasonEnvelope(scheduled)
      });
      await seasonGroup("Saturday Sealed");
      answers[DASHBOARD] = () => dashboardOf(scheduled, { focus: "upcoming" });

      const drafts = (await screen.findByLabelText("Saved drafts")) as HTMLSelectElement;
      await waitFor(() => expect(drafts.disabled).toBe(false));
      await user.selectOptions(drafts, "season-1");
      await user.click(screen.getByRole("button", { name: "Load" }));
      await confirmStep(user, "Load draft");
      await user.click(screen.getByRole("button", { name: "Save and publish" }));
      await confirmStep(user, "Save and publish");

      expect(await screen.findByText("Season saved and published.")).toBeTruthy();
      await waitFor(() => expect(path()).toBe("/commissioner/upcoming-seasons"));
      expect(await seasonGroup("Friday Sealed")).toBeTruthy();
    });

    it("indents the season's items, and on phones is a row of chips that can't widen the page", async () => {
      await renderPortal("/commissioner");

      const group = await seasonGroup("Friday Sealed");
      const heading = within(group).getByText("Friday Sealed");
      const manage = sidebarItem("Manage season");
      expect(cascadedValue(heading, "font-family")).toBe("var(--psl-font-display)");
      expect(cascadedValue(heading, "text-transform")).toBe("uppercase");
      // A long name with no spaces breaks instead of widening the sidebar.
      expect(cascadedValue(heading, "overflow-wrap")).toBe("anywhere");
      expect(cascadedValue(manage, "padding-left")).toBe("2.125rem");

      const phone = (element: Element, property: string) => cascadedValue(element, property, [], PHONE_VIEWPORT);
      expect(phone(sidebar(), "overflow-x")).toBe("auto");
      expect(phone(group, "display")).toBe("contents");
      expect(phone(heading, "display")).toBe("none");
      // The indent is the rail's; a chip has the same padding as the others.
      expect(phone(manage, "padding")).toBe("0.375rem 0.625rem");
    });
  });

  it.each(["/commissioner/seasons/season-1", "/commissioner/seasons/season-1/unknown"])(
    "redirects %s, which has no page, to the Dashboard, and Back skips it",
    async (unknown) => {
      const { countOf, user } = await renderPortal(["/commissioner/create-season", unknown]);

      await waitFor(() => expect(path()).toBe("/commissioner"));
      expect(highlighted()).toEqual(["Dashboard"]);
      expect(await screen.findByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
      expect(countOf(DASHBOARD)).toBe(1);

      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(path()).toBe("/commissioner/create-season"));
    }
  );

  describe("Manage season on an Upcoming Seasons row", () => {
    async function openRow() {
      const portal = await renderPortal("/commissioner/upcoming-seasons", {
        [UPCOMING]: () =>
          upcomingListResponse([seasonDetail({ ...saturday, lifecycle_phase: "scheduled", status: "scheduled" })])
      });
      await portal.user.click(await screen.findByRole("button", { name: "Expand upcoming season" }));
      return {
        ...portal,
        controls: within(screen.getByRole("region", { name: "Settings" })),
        manage: screen.getByRole("button", { name: "Manage season for Saturday Sealed" })
      };
    }

    it("sits beside Edit rules in the same style and opens that season's Manage page", async () => {
      const { manage, user } = await openRow();

      const editRules = screen.getByRole("button", { name: "Edit rules for Saturday Sealed" });
      expect(manage.nextElementSibling).toBe(editRules);
      expect(manage.className).toBe(editRules.className);

      await user.click(manage);
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
      expect(await screen.findByRole("button", { name: "Save settings" })).toBeTruthy();
    });

    it("asks before it drops unsaved settings", async () => {
      const { controls, manage, user } = await openRow();
      await user.click(controls.getByRole("button", { name: "Edit settings" }));
      await user.selectOptions(controls.getByLabelText("Participant limit"), "10");

      await user.click(manage);

      const dialog = await findLeaveDialog();
      expect(path()).toBe("/commissioner/upcoming-seasons");
      await user.click(within(dialog).getByRole("button", { name: "Leave without saving" }));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
    });
  });

  describe("Archive in Other seasons that need you", () => {
    async function openDashboard(season: Record<string, unknown>) {
      return renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf(friday, {
            seasons_needing_action: [
              { id: "season-2", name: "Saturday Sealed", action: "archive" },
              { id: "season-3", name: "Spring Sealed", action: "finish_catch_up" }
            ]
          }),
        "/api/v1/seasons/season-2": () => seasonEnvelope({ ...saturday, lifecycle_phase: "archive_ready", ...season })
      });
    }
    const lifecycle = () => screen.findByRole("region", { name: "Lifecycle" });

    it("goes to the season's Manage page with the focus on its Archive button, once, and archives nothing itself", async () => {
      const { countOf, user } = await openDashboard({ can_archive: true });
      const archive = await screen.findByRole("button", { name: "Archive Saturday Sealed" });
      expect(archive.textContent).toBe("Archive");
      expect(archive.className).toBe(
        screen.getByRole("button", { name: "Finish catch-up for Spring Sealed" }).className
      );

      await user.click(archive);

      const button = within(await lifecycle()).getByRole("button", { name: "Archive" });
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
      await waitFor(() => expect(document.activeElement).toBe(button));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(countOf("/api/v1/seasons/season-2/archive")).toBe(0);
      // Gone from the history entry, so a reload finds no request to move the focus.
      await waitFor(() => expect(screen.getByLabelText("History state").textContent).toBe("null"));

      await user.click(screen.getByRole("button", { name: "Browser Back" }));
      await waitFor(() => expect(path()).toBe("/commissioner"));
      await user.click(screen.getByRole("button", { name: "Browser Forward" }));
      await waitFor(() => expect(path()).toBe("/commissioner/seasons/season-2/manage"));
      await lifecycle();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Browser Forward" }));
    });

    it.each([
      { name: "is off", season: { can_archive: false } },
      { name: "is gone, the season being archived already", season: { can_archive: false, status: "archived" } }
    ])("focuses the Lifecycle heading when the Archive button $name", async ({ season }) => {
      const { user } = await openDashboard(season);

      await user.click(await screen.findByRole("button", { name: "Archive Saturday Sealed" }));

      const heading = within(await lifecycle()).getByRole("heading", { name: "Lifecycle" });
      await waitFor(() => expect(document.activeElement).toBe(heading));
    });

    it("leaves the focus alone when the Manage page is opened by the season's name", async () => {
      const { user } = await openDashboard({ can_archive: true });

      await user.click(await screen.findByRole("link", { name: "Saturday Sealed" }));

      const button = within(await lifecycle()).getByRole("button", { name: "Archive" });
      expect(document.activeElement).not.toBe(button);
    });
  });

  describe("Open playoff page on a finished season's card", () => {
    const noBracket = () =>
      jsonResponse({ error: { code: "playoff_not_found", message: "Playoff not found." } }, { status: 404 });

    async function openFinishedSeason(bracket: () => Response) {
      return renderPortal("/commissioner", {
        [DASHBOARD]: () =>
          dashboardOf({ ...friday, lifecycle_phase: "completed", status: "completed" }, { focus: "latest_completed" }),
        [PLAYOFFS]: bracket
      });
    }

    it("opens the season's playoff page, with no playoff prep", async () => {
      const { countOf, user } = await openFinishedSeason(() => playoffBracketEnvelope("finalized"));

      const open = await screen.findByRole("button", { name: "Open playoff page" });
      expect(open.className).toBe(
        within(screen.getByRole("region", { name: "Friday Sealed" })).getByRole("button", { name: "Open season" }).className
      );
      expect(screen.queryByRole("region", { name: "Playoff closeout and prep" })).toBeNull();
      expect(screen.queryByRole("button", { name: /Generate/ })).toBeNull();
      expect(countOf(PLAYOFFS)).toBe(1);
      expect(countOf("/api/v1/seasons/season-1/schedule")).toBe(0);

      await user.click(open);
      await waitFor(() => expect(path()).toBe("/seasons/season-1/playoffs/bracket-1"));
    });

    it("shows no button for a season without a bracket", async () => {
      const { countOf } = await openFinishedSeason(noBracket);

      expect(await screen.findByText("This season is over. Open the season to see its matches.")).toBeTruthy();
      await waitFor(() => expect(countOf(PLAYOFFS)).toBe(1));
      expect(screen.queryByRole("button", { name: "Open playoff page" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });

    it("offers Try again when the bracket can't be looked up, and keeps the season card", async () => {
      const { answers, user } = await openFinishedSeason(serverError);

      const center = await screen.findByRole("region", { name: "Message center" });
      const retry = await within(center).findByRole("button", { name: "Try again" });
      expect(screen.getByRole("heading", { name: "Friday Sealed" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Open season" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Open playoff page" })).toBeNull();

      answers[PLAYOFFS] = () => playoffBracketEnvelope("finalized");
      await user.click(retry);

      expect(await screen.findByRole("button", { name: "Open playoff page" })).toBeTruthy();
      expect(within(center).getByText("This season is over. Open the season to see its matches.")).toBeTruthy();
    });
  });

  // A session the server ends while a form is unsaved signs in again over the page, which stays (#939).
  describe("a session that ends with the Create a Season form unsaved (#939)", () => {
    const RULES = `# Winter rules\n\n${"Each match is best of three games, and the loser of a game picks who plays first. ".repeat(30)}`;

    function sessionEndedResponse(): Response {
      return jsonResponse({ error: { code: "unauthenticated", message: "Authentication required." } }, { status: 401 });
    }

    function otherCommissionerResponse(): Response {
      return jsonResponse({
        user: {
          id: "user-2",
          email: "other@example.test",
          username: "other_commish",
          display_name: null,
          email_verified: true,
          disabled: false,
          roles: ["member"],
          permissions: ["season_settings.write"]
        }
      });
    }

    // A request held until the test answers it; answer() waits for what the answer sets off.
    function held(): { answer: (response: Response) => Promise<void>; response: () => Promise<Response> } {
      let resolve: (response: Response) => void = () => undefined;
      const response = new Promise<Response>((settle) => {
        resolve = settle;
      });
      return {
        answer: async (next) => {
          await act(async () => {
            resolve(next);
            await new Promise((settle) => setTimeout(settle, 50));
          });
        },
        response: () => response
      };
    }

    // Signed in as commish on Create a Season; the draft save answers 401 until the next sign-in. The user menu's loads
    // (its profile and unread count) and Logout answer as given.
    function sessionEndsAtSaveDraft({
      login = () => verifiedUserResponse(["season_settings.write"]),
      logout = () => new Response(null, { status: 204 }),
      menuLoad
    }: {
      login?: () => Response | Promise<Response>;
      logout?: () => Response | Promise<Response>;
      menuLoad?: () => Promise<Response>;
    } = {}) {
      let sessionEnded = true;
      return vi
        .fn()
        .mockResolvedValueOnce(verifiedUserResponse(["season_settings.write"]))
        .mockResolvedValueOnce(createSeasonDefaultsResponse())
        .mockResolvedValueOnce(draftListResponse())
        .mockImplementation(async (path: string, init?: RequestInit) => {
          if (path === "/api/v1/auth/login" && init?.method === "POST") {
            sessionEnded = false;
            return login();
          }
          if (path === "/api/v1/auth/logout" && init?.method === "POST") {
            return logout();
          }
          if (menuLoad && (path === "/api/v1/profile/me" || path.startsWith("/api/v1/seasons/notifications"))) {
            return menuLoad();
          }
          if (path === "/api/v1/seasons/defaults/create") {
            return createSeasonDefaultsResponse();
          }
          if (path.startsWith("/api/v1/seasons/drafts?")) {
            return draftListResponse();
          }
          if (path === "/api/v1/seasons" && init?.method === "POST") {
            return sessionEnded
              ? sessionEndedResponse()
              : seasonEnvelope({ name: "Winter Sealed", selected_set: null, selected_set_id: null });
          }
          throw new Error(`Unexpected request: ${init?.method ?? "GET"} ${path}`);
        });
    }

    // Types the form and saves it into the ended session: the sign-in step opens over the page, which is out of reach.
    async function saveDraftIntoTheEndedSession(): Promise<HTMLElement> {
      fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Winter Sealed" } });
      fireEvent.change(screen.getByLabelText("Rules text"), { target: { value: RULES } });
      fireEvent.click(await findEnabledButton("Save draft"));
      await fireConfirmStep("Save draft");

      const signIn = await screen.findByRole("dialog", { name: "Sign in again" });
      expect(
        within(signIn).getByText(
          "Your session ended. Sign in again to keep your unsaved changes to this form, then save them."
        )
      ).toBeTruthy();
      expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();
      expect(screen.getByLabelText("Season name").closest("[inert]")).not.toBeNull();
      expect(signIn.closest("[inert]")).toBeNull();
      return signIn;
    }

    async function submitSignIn(user: ReturnType<typeof userEvent.setup>, signIn: HTMLElement, identifier: string) {
      await user.type(within(signIn).getByLabelText("Username or email"), identifier);
      await user.type(within(signIn).getByLabelText("Password"), "Passw0rd!");
      await user.click(within(signIn).getByRole("button", { name: "Log in" }));
    }

    async function signInAgain(user: ReturnType<typeof userEvent.setup>, signIn: HTMLElement, identifier: string) {
      await submitSignIn(user, signIn, identifier);
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sign in again" })).toBeNull());
    }

    function logoutCalls(fetchMock: ReturnType<typeof vi.fn>): number {
      return fetchMock.mock.calls.filter(([path]) => path === "/api/v1/auth/logout").length;
    }

    it("keeps the typed form for the same player, who saves it again after signing in", async () => {
      const fetchMock = sessionEndsAtSaveDraft();
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      const signIn = await saveDraftIntoTheEndedSession();
      await signInAgain(user, signIn, "commish");

      expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("Winter Sealed");
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe(RULES);
      expect(screen.getByLabelText("Season name").closest("[inert]")).toBeNull();
      expect(await screen.findByText("Signed in as commish.")).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledWith("/api/v1/auth/login", expect.objectContaining({ method: "POST" }));

      // The save step is still open: the player presses Save draft again themselves.
      await fireConfirmStep("Save draft");
      expect(await screen.findByText("Draft saved.")).toBeTruthy();
      const draftSaves = fetchMock.mock.calls.filter(
        ([path, init]) => path === "/api/v1/seasons" && (init as RequestInit | undefined)?.method === "POST"
      );
      expect(draftSaves).toHaveLength(2);
      expect(String((draftSaves[1][1] as RequestInit).body)).toContain('"name":"Winter Sealed"');
    });

    it("drops the kept form when another account signs in over it", async () => {
      globalThis.fetch = sessionEndsAtSaveDraft({ login: otherCommissionerResponse }) as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      const signIn = await saveDraftIntoTheEndedSession();
      await signInAgain(user, signIn, "other_commish");

      // One player's edits never stay under another's account: the page starts over for them.
      await waitFor(() => expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe(""));
      expect((screen.getByLabelText("Rules text") as HTMLTextAreaElement).value).toBe("");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByLabelText("Season name").closest("[inert]")).toBeNull();
    });

    it("leaves the kept form for Log in, with the session-ended message, from the sign-in step", async () => {
      globalThis.fetch = sessionEndsAtSaveDraft() as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      const signIn = await saveDraftIntoTheEndedSession();
      await user.click(within(signIn).getByRole("button", { name: "Leave without saving" }));

      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(await screen.findByText("Your session ended. Sign in again.")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByLabelText("Season name")).toBeNull();
    });

    // The sign-in's answer would set a session cookie whatever the page does, so Leave waits for it.
    it("keeps Leave without saving off while a sign-in is out, and on again once it is refused", async () => {
      const login = held();
      const fetchMock = sessionEndsAtSaveDraft({ login: login.response });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      const signIn = await saveDraftIntoTheEndedSession();
      await submitSignIn(user, signIn, "commish");
      const leave = within(signIn).getByRole("button", { name: "Leave without saving" }) as HTMLButtonElement;

      expect(leave.disabled).toBe(true);
      await user.click(leave);
      expect(screen.queryByRole("form", { name: "Log in" })).toBeNull();
      expect(screen.getByRole("dialog", { name: "Sign in again" })).toBe(signIn);

      await login.answer(
        jsonResponse(
          { error: { code: "invalid_credentials", message: "Invalid email/username or password." } },
          { status: 401 }
        )
      );
      expect(await within(signIn).findByText("Invalid email/username or password.")).toBeTruthy();
      expect(leave.disabled).toBe(false);
      await user.click(leave);
      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(logoutCalls(fetchMock)).toBe(0);
    });

    function loginCalls(fetchMock: ReturnType<typeof vi.fn>): number {
      return fetchMock.mock.calls.filter(([path]) => path === "/api/v1/auth/login").length;
    }

    // Confirms Sign out on the typed form and holds its request; meanwhile the user menu's loads find the session ended.
    // Sign out decides first: the page stays out of reach with no sign-in offered, which would race it for the cookie.
    async function endTheSessionUnderARunningSignOut(login?: () => Response) {
      let endMenuLoads: () => void = () => undefined;
      const menuLoadsEnd = new Promise<void>((resolve) => {
        endMenuLoads = resolve;
      });
      const logout = held();
      const fetchMock = sessionEndsAtSaveDraft({
        login,
        logout: logout.response,
        menuLoad: async () => {
          await menuLoadsEnd;
          return sessionEndedResponse();
        }
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const user = userEvent.setup();

      renderAt("/commissioner/create-season");
      fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Winter Sealed" } });
      await user.click(screen.getByRole("button", { name: "Open user menu" }));
      await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
      await confirmStep(user, "Leave without saving");
      await act(async () => {
        endMenuLoads();
        await new Promise((settle) => setTimeout(settle, 50));
      });

      expect(screen.queryByRole("dialog", { name: "Sign in again" })).toBeNull();
      expect(screen.getByLabelText("Season name").closest("[inert]")).not.toBeNull();
      expect(loginCalls(fetchMock)).toBe(0);
      return { fetchMock, logout, user };
    }

    it.each([
      ["answers 204", () => new Response(null, { status: 204 })],
      ["answers 401", sessionEndedResponse]
    ])("finishes a running Sign out that %s after a request found the session ended under it", async (_label, answer) => {
      const { fetchMock, logout } = await endTheSessionUnderARunningSignOut();

      await logout.answer(answer());

      expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
      expect(await screen.findByText("Signed out.")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(logoutCalls(fetchMock)).toBe(1);
      expect(loginCalls(fetchMock)).toBe(0);
    });

    it.each([
      ["another account gets the page anew", "other_commish"],
      ["the same player keeps the draft and saves it", "commish"]
    ])("offers the sign-in step once a running Sign out fails after the session ended under it, and %s", async (_label, username) => {
      const { fetchMock, logout, user } = await endTheSessionUnderARunningSignOut(
        username === "commish" ? undefined : otherCommissionerResponse
      );

      await logout.answer(
        jsonResponse({ error: { code: "service_unavailable", message: "Try again later." } }, { status: 503 })
      );

      // The failed Sign out's step names the ended page's changes, so the sign-in step takes its place.
      const signIn = await screen.findByRole("dialog", { name: "Sign in again" });
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull());
      await signInAgain(user, signIn, username);

      expect(await screen.findByText(`Signed in as ${username}.`)).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("button", { name: "Open user menu" })).toBeTruthy();
      expect(logoutCalls(fetchMock)).toBe(1);
      if (username === "commish") {
        expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe("Winter Sealed");
        fireEvent.click(await findEnabledButton("Save draft"));
        await fireConfirmStep("Save draft");
        expect(await screen.findByText("Draft saved.")).toBeTruthy();
      } else {
        await waitFor(() => expect((screen.getByLabelText("Season name") as HTMLInputElement).value).toBe(""));
      }
    });

    // The shell's Logout step names the ended page's unsaved changes and would sign out whoever is signed in by then.
    it.each(["another account signs in", "the player leaves"])(
      "closes an open Logout step when a menu request finds the session ended, and %s",
      async (ending) => {
        let endMenuLoads: () => void = () => undefined;
        const menuLoadsEnd = new Promise<void>((resolve) => {
          endMenuLoads = resolve;
        });
        const fetchMock = sessionEndsAtSaveDraft({
          login: otherCommissionerResponse,
          menuLoad: async () => {
            await menuLoadsEnd;
            return sessionEndedResponse();
          }
        });
        globalThis.fetch = fetchMock as unknown as typeof fetch;
        const user = userEvent.setup();

        renderAt("/commissioner/create-season");
        fireEvent.change(await screen.findByLabelText("Season name"), { target: { value: "Winter Sealed" } });
        await user.click(screen.getByRole("button", { name: "Open user menu" }));
        await user.click(await screen.findByRole("menuitem", { name: "Logout" }));
        expect(await screen.findByRole("dialog", { name: "Leave without saving?" })).toBeTruthy();

        await act(async () => {
          endMenuLoads();
          await new Promise((settle) => setTimeout(settle, 50));
        });
        const signIn = await screen.findByRole("dialog", { name: "Sign in again" });
        expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();

        if (ending === "another account signs in") {
          await signInAgain(user, signIn, "other_commish");
          expect(await screen.findByText("Signed in as other_commish.")).toBeTruthy();
        } else {
          await user.click(within(signIn).getByRole("button", { name: "Leave without saving" }));
          expect(await screen.findByRole("form", { name: "Log in" })).toBeTruthy();
        }
        expect(screen.queryByRole("dialog", { name: "Leave without saving?" })).toBeNull();
        expect(logoutCalls(fetchMock)).toBe(0);
      }
    );
  });
});
