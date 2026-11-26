import { ApiClientError, apiFetch } from "./client";
import type { SeasonStatus } from "./seasons";

// Hand-written: the backend mounts /sandbox only when the sandbox is on, so these paths are not in openapi.json.

const INVALID_STATUS = "Invalid sandbox status response.";
const INVALID_CLOCK = "Invalid sandbox clock response.";
const INVALID_WEEK = "Invalid sandbox week response.";
// Mirrors the server's MAX_CLOCK_OFFSET (3653 days) in backend/app/modules/sandbox/services.py.
const MAX_SANDBOX_OFFSET_SECONDS = 3653 * 86_400;

export interface SandboxClock {
  now: string;
  realNow: string;
  offsetSeconds: number;
  businessToday: string;
}

export interface SandboxJumpTarget {
  key: string;
  label: string;
  targetDate: string;
}

export interface SandboxSeasonSummary {
  id: string;
  name: string;
  status: SeasonStatus;
  phase: string;
  currentWeek: number | null;
  activeParticipantCount: number;
  openRegularMatchCount: number;
  readyPlayoffMatchCount: number;
  seasonStartDate: string | null;
  seasonEndDate: string | null;
  playoffStartDate: string | null;
  playoffEndDate: string | null;
  playoffSlots: number;
  jumpTargets: SandboxJumpTarget[];
}

export interface SandboxUserSummary {
  id: string;
  username: string;
  displayName: string | null;
  roleSlugs: string[];
}

export interface SandboxStatus {
  enabled: boolean;
  currentUserId: string;
  clock: SandboxClock | null;
  seasons: SandboxSeasonSummary[];
  users: SandboxUserSummary[];
}

export interface SandboxCompletedPlayer {
  userId: string;
  username: string;
  cardsAdded: number;
  // Null in the playoffs.
  remainingAllowance: number | null;
  // Null when no Sandbox Deck was saved (see errors).
  deckCardCount: number | null;
  matchesReported: number;
  errors: string[];
}

export interface SandboxOpenMatch {
  matchId: string;
  reason: "excluded_player" | "no_sandbox_deck" | "disputed" | "error";
  errorCode: string | null;
}

export interface SandboxCompleteWeekResult {
  phase: string;
  // Null in the playoffs.
  weekCompleted: number | null;
  sandboxDate: string;
  // False when failed work held the clock; a retry runs the same week.
  clockAdvanced: boolean;
  playoffsFinalized: boolean;
  players: SandboxCompletedPlayer[];
  openMatches: SandboxOpenMatch[];
}

// The backend takes exactly one of these.
export type SandboxClockUpdate =
  | { reset: true }
  | { advanceDays: number }
  | { targetDate: string }
  | { targetNow: string };

// Resolves to null when the sandbox is off: the route is not mounted, so the backend answers 404.
export async function loadSandboxStatus(): Promise<SandboxStatus | null> {
  let response: unknown;
  try {
    response = await apiFetch<unknown>("/sandbox/status");
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) {
      return null;
    }
    throw error;
  }
  return normalizeStatus(response);
}

export async function updateSandboxClock(update: SandboxClockUpdate): Promise<SandboxClock> {
  const response = await apiFetch<unknown>("/sandbox/clock", {
    body: clockUpdateBody(update),
    method: "PUT"
  });
  return normalizeClock(response);
}

export async function switchSandboxUser(userId: string): Promise<void> {
  await apiFetch<undefined>("/sandbox/switch-user", {
    body: { user_id: userId },
    method: "POST"
  });
}

// A 409 (sandbox_week_not_available) carries the next step as its message.
export async function completeSandboxWeek(
  seasonId: string,
  includeCurrentUser: boolean
): Promise<SandboxCompleteWeekResult> {
  const response = await apiFetch<unknown>(`/sandbox/seasons/${encodeURIComponent(seasonId)}/complete-week`, {
    body: { include_current_user: includeCurrentUser },
    method: "POST"
  });
  return normalizeCompleteWeek(response);
}

function normalizeCompleteWeek(value: unknown): SandboxCompleteWeekResult {
  const result = requireRecord(value, INVALID_WEEK);
  return {
    phase: readString(result, "phase", INVALID_WEEK),
    weekCompleted: typeof result.week_completed === "number" ? result.week_completed : null,
    sandboxDate: readString(result, "sandbox_date", INVALID_WEEK),
    clockAdvanced: result.clock_advanced === true,
    playoffsFinalized: result.playoffs_finalized === true,
    players: readArray(result, "players").map((item) => {
      const player = requireRecord(item, INVALID_WEEK);
      return {
        userId: readString(player, "user_id", INVALID_WEEK),
        username: readString(player, "username", INVALID_WEEK),
        cardsAdded: readNumber(player, "cards_added", INVALID_WEEK),
        remainingAllowance: typeof player.remaining_allowance === "number" ? player.remaining_allowance : null,
        deckCardCount: typeof player.deck_card_count === "number" ? player.deck_card_count : null,
        matchesReported: readNumber(player, "matches_reported", INVALID_WEEK),
        errors: readArray(player, "errors").filter((error): error is string => typeof error === "string")
      };
    }),
    openMatches: readArray(result, "open_matches").map((item) => {
      const match = requireRecord(item, INVALID_WEEK);
      return {
        matchId: readString(match, "match_id", INVALID_WEEK),
        reason: readString(match, "reason", INVALID_WEEK) as SandboxOpenMatch["reason"],
        errorCode: readNullableString(match, "error_code")
      };
    })
  };
}

function clockUpdateBody(update: SandboxClockUpdate): Record<string, unknown> {
  if ("reset" in update) {
    return { reset: true };
  }
  if ("advanceDays" in update) {
    return { advance_days: update.advanceDays };
  }
  if ("targetDate" in update) {
    return { target_date: update.targetDate };
  }
  return { target_now: update.targetNow };
}

function normalizeStatus(value: unknown): SandboxStatus {
  const status = requireRecord(value, INVALID_STATUS);
  return {
    enabled: status.enabled === true,
    currentUserId: readString(status, "current_user_id", INVALID_STATUS),
    clock: status.clock == null ? null : normalizeClock(status.clock),
    seasons: readArray(status, "seasons").map(normalizeSeasonSummary),
    users: readArray(status, "users").map(normalizeUserSummary)
  };
}

export function isValidSandboxOffsetSeconds(offsetSeconds: number): boolean {
  return Number.isInteger(offsetSeconds) && Math.abs(offsetSeconds) <= MAX_SANDBOX_OFFSET_SECONDS;
}

function normalizeClock(value: unknown): SandboxClock {
  const clock = requireRecord(value, INVALID_CLOCK);
  const offsetSeconds = readNumber(clock, "offset_seconds", INVALID_CLOCK);
  if (!isValidSandboxOffsetSeconds(offsetSeconds)) {
    throw new Error(INVALID_CLOCK);
  }
  return {
    now: readString(clock, "now", INVALID_CLOCK),
    realNow: readString(clock, "real_now", INVALID_CLOCK),
    offsetSeconds,
    businessToday: readString(clock, "business_today", INVALID_CLOCK)
  };
}

function normalizeSeasonSummary(value: unknown): SandboxSeasonSummary {
  const season = requireRecord(value, INVALID_STATUS);
  return {
    id: readString(season, "id", INVALID_STATUS),
    name: readString(season, "name", INVALID_STATUS),
    status: readString(season, "status", INVALID_STATUS) as SeasonStatus,
    phase: readString(season, "phase", INVALID_STATUS),
    currentWeek: typeof season.current_week === "number" ? season.current_week : null,
    activeParticipantCount: readNumber(season, "active_participant_count", INVALID_STATUS),
    openRegularMatchCount: readNumber(season, "open_regular_match_count", INVALID_STATUS),
    readyPlayoffMatchCount: readNumber(season, "ready_playoff_match_count", INVALID_STATUS),
    seasonStartDate: readNullableString(season, "season_start_date"),
    seasonEndDate: readNullableString(season, "season_end_date"),
    playoffStartDate: readNullableString(season, "playoff_start_date"),
    playoffEndDate: readNullableString(season, "playoff_end_date"),
    playoffSlots: readNumber(season, "playoff_slots", INVALID_STATUS),
    jumpTargets: readArray(season, "jump_targets").map((target) => {
      const jumpTarget = requireRecord(target, INVALID_STATUS);
      return {
        key: readString(jumpTarget, "key", INVALID_STATUS),
        label: readString(jumpTarget, "label", INVALID_STATUS),
        targetDate: readString(jumpTarget, "target_date", INVALID_STATUS)
      };
    })
  };
}

function normalizeUserSummary(value: unknown): SandboxUserSummary {
  const user = requireRecord(value, INVALID_STATUS);
  return {
    id: readString(user, "id", INVALID_STATUS),
    username: readString(user, "username", INVALID_STATUS),
    displayName: readNullableString(user, "display_name"),
    roleSlugs: readArray(user, "role_slugs").filter((slug): slug is string => typeof slug === "string")
  };
}

function requireRecord(value: unknown, errorMessage: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(errorMessage);
  }
  return value as Record<string, unknown>;
}

function readArray(value: Record<string, unknown>, field: string): unknown[] {
  const fieldValue = value[field];
  return Array.isArray(fieldValue) ? fieldValue : [];
}

function readString(value: Record<string, unknown>, field: string, errorMessage: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== "string") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readNullableString(value: Record<string, unknown>, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" ? fieldValue : null;
}

function readNumber(value: Record<string, unknown>, field: string, errorMessage: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}
