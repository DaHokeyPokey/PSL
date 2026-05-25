import { apiFetch } from "./client";

export type ScryfallSyncRunStatus = "failed" | "pending" | "running" | "succeeded";

export interface ScryfallSyncRunSummary {
  id: string;
  status: ScryfallSyncRunStatus;
  startedAt: string;
  finishedAt: string | null;
  setsSeenCount: number;
  setsUpsertedCount: number;
  setsFailedCount: number;
  cardsSeenCount: number;
  cardsUpsertedCount: number;
  cardsFailedCount: number;
  safeErrorSummary: string | null;
}

export interface ScryfallSyncStatus {
  isRunning: boolean;
  latestRun: ScryfallSyncRunSummary | null;
}

export interface ScryfallSyncRunResult {
  run: ScryfallSyncRunSummary;
}

export async function loadScryfallSyncStatus(): Promise<ScryfallSyncStatus> {
  const response = await apiFetch<unknown>("/admin/scryfall-sync");
  return normalizeScryfallSyncStatus(response);
}

export async function triggerScryfallSync(): Promise<ScryfallSyncRunResult> {
  const response = await apiFetch<unknown>("/admin/scryfall-sync", { method: "POST" });
  const body = requireRecord(response);
  return { run: normalizeRun(body.run) };
}

function normalizeScryfallSyncStatus(response: unknown): ScryfallSyncStatus {
  const body = requireRecord(response);
  return {
    isRunning: body.is_running === true,
    latestRun: body.latest_run === null ? null : normalizeRun(body.latest_run)
  };
}

function normalizeRun(value: unknown): ScryfallSyncRunSummary {
  const run = requireRecord(value);
  return {
    id: readString(run, "id"),
    status: readStatus(run, "status"),
    startedAt: readString(run, "started_at"),
    finishedAt: readNullableString(run, "finished_at"),
    setsSeenCount: readNumber(run, "sets_seen_count"),
    setsUpsertedCount: readNumber(run, "sets_upserted_count"),
    setsFailedCount: readNumber(run, "sets_failed_count"),
    cardsSeenCount: readNumber(run, "cards_seen_count"),
    cardsUpsertedCount: readNumber(run, "cards_upserted_count"),
    cardsFailedCount: readNumber(run, "cards_failed_count"),
    safeErrorSummary: readNullableString(run, "safe_error_summary")
  };
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error("Invalid Scryfall sync response.");
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: Record<string, unknown>, field: string): string {
  const fieldValue = value[field];
  if (typeof fieldValue !== "string") {
    throw new Error("Invalid Scryfall sync response.");
  }
  return fieldValue;
}

function readNullableString(value: Record<string, unknown>, field: string): string | null {
  const fieldValue = value[field];
  return typeof fieldValue === "string" ? fieldValue : null;
}

function readNumber(value: Record<string, unknown>, field: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") {
    throw new Error("Invalid Scryfall sync response.");
  }
  return fieldValue;
}

function readStatus(value: Record<string, unknown>, field: string): ScryfallSyncRunStatus {
  const fieldValue = value[field];
  if (
    fieldValue === "failed" ||
    fieldValue === "pending" ||
    fieldValue === "running" ||
    fieldValue === "succeeded"
  ) {
    return fieldValue;
  }
  throw new Error("Invalid Scryfall sync response.");
}
