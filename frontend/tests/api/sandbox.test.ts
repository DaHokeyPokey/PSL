import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiClientError } from "../../src/api/client";
import {
  completeSandboxWeek,
  loadSandboxStatus,
  switchSandboxUser,
  updateSandboxClock
} from "../../src/api/sandbox";

vi.unmock("../../src/api/sandbox");

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

function clockBody(offsetSeconds = 86_400) {
  return {
    now: "2026-06-04T12:00:00Z",
    real_now: "2026-06-03T12:00:00Z",
    offset_seconds: offsetSeconds,
    business_today: "2026-06-04"
  };
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("loadSandboxStatus", () => {
  it("loads /sandbox/status with cookie credentials and normalizes it to camelCase", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        enabled: true,
        current_user_id: "user-1",
        clock: clockBody(),
        seasons: [
          {
            id: "season-1",
            name: "Sandbox Season",
            status: "active",
            phase: "regular_season",
            current_week: 2,
            active_participant_count: 4,
            open_regular_match_count: 3,
            ready_playoff_match_count: 0,
            season_start_date: "2026-05-26",
            season_end_date: "2026-07-21",
            playoff_start_date: null,
            playoff_end_date: null,
            playoff_slots: 4,
            jump_targets: [{ key: "week_3", label: "Week 3", target_date: "2026-06-09" }]
          }
        ],
        users: [
          { id: "user-1", username: "commish", display_name: null, role_slugs: ["member", "commissioner"] }
        ]
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const status = await loadSandboxStatus();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/sandbox/status",
      expect.objectContaining({ credentials: "include" })
    );
    expect(status).toEqual({
      enabled: true,
      currentUserId: "user-1",
      clock: {
        now: "2026-06-04T12:00:00Z",
        realNow: "2026-06-03T12:00:00Z",
        offsetSeconds: 86_400,
        businessToday: "2026-06-04"
      },
      seasons: [
        {
          id: "season-1",
          name: "Sandbox Season",
          status: "active",
          phase: "regular_season",
          currentWeek: 2,
          activeParticipantCount: 4,
          openRegularMatchCount: 3,
          readyPlayoffMatchCount: 0,
          seasonStartDate: "2026-05-26",
          seasonEndDate: "2026-07-21",
          playoffStartDate: null,
          playoffEndDate: null,
          playoffSlots: 4,
          jumpTargets: [{ key: "week_3", label: "Week 3", targetDate: "2026-06-09" }]
        }
      ],
      users: [{ id: "user-1", username: "commish", displayName: null, roleSlugs: ["member", "commissioner"] }]
    });
  });

  it("treats a missing clock section as no clock", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ enabled: true, current_user_id: "user-1" })
    ) as unknown as typeof fetch;

    await expect(loadSandboxStatus()).resolves.toEqual({
      enabled: true,
      currentUserId: "user-1",
      clock: null,
      seasons: [],
      users: []
    });
  });

  it("returns null when the sandbox is off (404)", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "not_found", message: "Not Found" } }, { status: 404 })
    ) as unknown as typeof fetch;

    await expect(loadSandboxStatus()).resolves.toBeNull();
  });

  it("rethrows other errors and rejects a malformed body", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: { code: "server_error", message: "Boom" } }, { status: 500 })
    ) as unknown as typeof fetch;
    await expect(loadSandboxStatus()).rejects.toBeInstanceOf(ApiClientError);

    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ enabled: true, current_user_id: "user-1", clock: { offset_seconds: "soon" } })
    ) as unknown as typeof fetch;
    await expect(loadSandboxStatus()).rejects.toThrow("Invalid sandbox clock response.");
  });
});

describe("sandbox offset limits", () => {
  // The server's 10-year limit (MAX_CLOCK_OFFSET, 3653 days).
  const maxOffsetSeconds = 3653 * 86_400;

  it.each([1.5, maxOffsetSeconds + 1, -maxOffsetSeconds - 1])(
    "rejects an offset that is not a whole number of seconds within the limit (%s)",
    async (offsetSeconds) => {
      globalThis.fetch = vi.fn(async () =>
        jsonResponse({ enabled: true, current_user_id: "user-1", clock: clockBody(offsetSeconds) })
      ) as unknown as typeof fetch;

      await expect(loadSandboxStatus()).rejects.toThrow("Invalid sandbox clock response.");
    }
  );

  it("accepts an offset of exactly the limit", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ enabled: true, current_user_id: "user-1", clock: clockBody(-maxOffsetSeconds) })
    ) as unknown as typeof fetch;

    await expect(loadSandboxStatus()).resolves.toMatchObject({ clock: { offsetSeconds: -maxOffsetSeconds } });
  });
});

describe("updateSandboxClock", () => {
  it.each([
    [{ reset: true } as const, { reset: true }],
    [{ advanceDays: 7 }, { advance_days: 7 }],
    [{ targetDate: "2026-06-09" }, { target_date: "2026-06-09" }],
    [{ targetNow: "2026-06-09T15:00:00Z" }, { target_now: "2026-06-09T15:00:00Z" }]
  ])("sends %o as one snake_case choice and returns the new clock", async (update, body) => {
    const fetchMock = vi.fn(async () => jsonResponse(clockBody(604_800)));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const clock = await updateSandboxClock(update);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/sandbox/clock",
      expect.objectContaining({ body: JSON.stringify(body), method: "PUT" })
    );
    expect(clock.offsetSeconds).toBe(604_800);
  });
});

describe("switchSandboxUser", () => {
  it("posts the target user id", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await switchSandboxUser("user-2");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/sandbox/switch-user",
      expect.objectContaining({ body: JSON.stringify({ user_id: "user-2" }), method: "POST" })
    );
  });
});

describe("completeSandboxWeek", () => {
  it("posts include_current_user for the season and normalizes the summary to camelCase", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        phase: "regular_season",
        week_completed: 2,
        sandbox_date: "2026-06-09",
        clock_advanced: true,
        playoffs_finalized: false,
        players: [
          {
            user_id: "user-2",
            username: "commish",
            cards_added: 5,
            remaining_allowance: 0,
            deck_card_count: 45,
            matches_reported: 1,
            errors: []
          }
        ],
        open_matches: [{ match_id: "match-1", reason: "excluded_player", error_code: null }]
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const result = await completeSandboxWeek("season-1", true);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/sandbox/seasons/season-1/complete-week",
      expect.objectContaining({ body: JSON.stringify({ include_current_user: true }), method: "POST" })
    );
    expect(result).toEqual({
      phase: "regular_season",
      weekCompleted: 2,
      sandboxDate: "2026-06-09",
      clockAdvanced: true,
      playoffsFinalized: false,
      players: [
        {
          userId: "user-2",
          username: "commish",
          cardsAdded: 5,
          remainingAllowance: 0,
          deckCardCount: 45,
          matchesReported: 1,
          errors: []
        }
      ],
      openMatches: [{ matchId: "match-1", reason: "excluded_player", errorCode: null }]
    });
  });

  it("rejects with the server's guidance when the week is not available (409)", async () => {
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: "sandbox_week_not_available",
            message: "Generate and publish the playoff bracket, then jump to Playoffs start."
          }
        },
        { status: 409 }
      )
    ) as unknown as typeof fetch;

    await expect(completeSandboxWeek("season-1", false)).rejects.toMatchObject({
      code: "sandbox_week_not_available",
      userMessage: "Generate and publish the playoff bracket, then jump to Playoffs start."
    });
  });

  it("rejects a malformed summary", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ phase: "regular_season" })) as unknown as typeof fetch;

    await expect(completeSandboxWeek("season-1", false)).rejects.toThrow("Invalid sandbox week response.");
  });
});
