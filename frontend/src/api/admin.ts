import { apiFetch } from "./client";

const INVALID_RBAC_RESPONSE = "Invalid Admin RBAC response.";
const INVALID_SCRYFALL_RESPONSE = "Invalid Scryfall sync response.";

export interface AdminRole {
  id: string;
  slug: string;
  displayName: string;
  description: string | null;
  isProtected: boolean;
  isSystem: boolean;
  isDefault: boolean;
  isAdminRole: boolean;
  deletedAt: string | null;
  permissions: string[];
}

export interface AdminPermission {
  id: string;
  moduleName: string;
  action: string;
  permissionKey: string;
  displayName: string;
  description: string | null;
  isWildcard: boolean;
  isAdminOnly: boolean;
  isAssignable: boolean;
}

export interface AdminRbacRolesResponse {
  roles: AdminRole[];
}

export interface AdminRbacPermissionsResponse {
  permissions: AdminPermission[];
}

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

export async function loadAdminRbacRoles(): Promise<AdminRbacRolesResponse> {
  const response = await apiFetch<unknown>("/admin/rbac/roles");
  const body = requireRecord(response, INVALID_RBAC_RESPONSE);
  return { roles: readArray(body, "roles", normalizeAdminRole, INVALID_RBAC_RESPONSE) };
}

export async function loadAdminRbacPermissions(): Promise<AdminRbacPermissionsResponse> {
  const response = await apiFetch<unknown>("/admin/rbac/permissions");
  const body = requireRecord(response, INVALID_RBAC_RESPONSE);
  return {
    permissions: readArray(
      body,
      "permissions",
      normalizeAdminPermission,
      INVALID_RBAC_RESPONSE
    )
  };
}

export async function loadScryfallSyncStatus(): Promise<ScryfallSyncStatus> {
  const response = await apiFetch<unknown>("/admin/scryfall-sync");
  return normalizeScryfallSyncStatus(response);
}

export async function triggerScryfallSync(): Promise<ScryfallSyncRunResult> {
  const response = await apiFetch<unknown>("/admin/scryfall-sync", { method: "POST" });
  const body = requireRecord(response, INVALID_SCRYFALL_RESPONSE);
  return { run: normalizeRun(body.run) };
}

function normalizeScryfallSyncStatus(response: unknown): ScryfallSyncStatus {
  const body = requireRecord(response, INVALID_SCRYFALL_RESPONSE);
  return {
    isRunning: body.is_running === true,
    latestRun: body.latest_run === null ? null : normalizeRun(body.latest_run)
  };
}

function normalizeRun(value: unknown): ScryfallSyncRunSummary {
  const run = requireRecord(value, INVALID_SCRYFALL_RESPONSE);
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

function normalizeAdminRole(value: unknown): AdminRole {
  const role = requireRecord(value, INVALID_RBAC_RESPONSE);
  return {
    id: readString(role, "id", INVALID_RBAC_RESPONSE),
    slug: readString(role, "slug", INVALID_RBAC_RESPONSE),
    displayName: readString(role, "display_name", INVALID_RBAC_RESPONSE),
    description: readNullableString(role, "description"),
    isProtected: readBoolean(role, "is_protected"),
    isSystem: readBoolean(role, "is_system"),
    isDefault: readBoolean(role, "is_default"),
    isAdminRole: readBoolean(role, "is_admin_role"),
    deletedAt: readNullableString(role, "deleted_at"),
    permissions: readStringArray(role, "permissions", INVALID_RBAC_RESPONSE)
  };
}

function normalizeAdminPermission(value: unknown): AdminPermission {
  const permission = requireRecord(value, INVALID_RBAC_RESPONSE);
  return {
    id: readString(permission, "id", INVALID_RBAC_RESPONSE),
    moduleName: readString(permission, "module_name", INVALID_RBAC_RESPONSE),
    action: readString(permission, "action", INVALID_RBAC_RESPONSE),
    permissionKey: readString(permission, "permission_key", INVALID_RBAC_RESPONSE),
    displayName: readString(permission, "display_name", INVALID_RBAC_RESPONSE),
    description: readNullableString(permission, "description"),
    isWildcard: readBoolean(permission, "is_wildcard"),
    isAdminOnly: readBoolean(permission, "is_admin_only"),
    isAssignable: readBoolean(permission, "is_assignable")
  };
}

function requireRecord(value: unknown, errorMessage: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(errorMessage);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(
  value: Record<string, unknown>,
  field: string,
  errorMessage = INVALID_SCRYFALL_RESPONSE
): string {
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

function readNumber(value: Record<string, unknown>, field: string): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") {
    throw new Error(INVALID_SCRYFALL_RESPONSE);
  }
  return fieldValue;
}

function readBoolean(value: Record<string, unknown>, field: string): boolean {
  const fieldValue = value[field];
  if (typeof fieldValue !== "boolean") {
    throw new Error(INVALID_RBAC_RESPONSE);
  }
  return fieldValue;
}

function readStringArray(
  value: Record<string, unknown>,
  field: string,
  errorMessage: string
): string[] {
  const fieldValue = value[field];
  if (!Array.isArray(fieldValue) || fieldValue.some((item) => typeof item !== "string")) {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readArray<TItem>(
  value: Record<string, unknown>,
  field: string,
  normalizeItem: (item: unknown) => TItem,
  errorMessage: string
): TItem[] {
  const fieldValue = value[field];
  if (!Array.isArray(fieldValue)) {
    throw new Error(errorMessage);
  }
  return fieldValue.map(normalizeItem);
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
  throw new Error(INVALID_SCRYFALL_RESPONSE);
}
