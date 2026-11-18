import { apiFetch } from "./client";

const INVALID_RBAC_RESPONSE = "Invalid Admin RBAC response.";
const INVALID_ADMIN_AUDIT_RESPONSE = "Invalid Admin audit log response.";
const INVALID_ADMIN_HEALTH_RESPONSE = "Invalid Admin health response.";
const INVALID_ADMIN_MEMBER_RESPONSE = "Invalid Admin member response.";
const INVALID_SCRYFALL_RESPONSE = "Invalid Scryfall sync response.";
const INVALID_MIDSEASON_IMPORT_RESPONSE = "Invalid midseason import response.";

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

export interface AdminCreateRolePayload {
  description?: string | null;
  displayName: string;
  slug: string;
}

export interface AdminPagination {
  hasMore: boolean;
  limit: number;
  offset: number;
}

export interface AdminMemberSummary {
  id: string;
  username: string;
  displayName: string | null;
  status: string;
  emailVerified: boolean;
  pendingInvite: boolean;
  inviteEmail: string | null;
  lastLoginAt: string | null;
  createdAt: string | null;
  roles: string[];
  effectivePermissions: string[];
}

export interface AdminMemberListRequest {
  limit?: number;
  offset?: number;
  query?: string;
}

export interface AdminMemberListResponse {
  items: AdminMemberSummary[];
  pagination: AdminPagination;
}

export interface AdminAccountInviteResponse {
  email: string;
  expiresAt: string;
  message: string;
}

export interface AdminMemberRolesResponse {
  userId: string;
  roles: string[];
}

export type AdminAuditOutcome = "denied" | "failed" | "succeeded";

export interface AdminAuditLog {
  id: string;
  action: string;
  outcome: AdminAuditOutcome;
  actorUserId: string | null;
  resourceType: string | null;
  resourceId: string | null;
  seasonId: string | null;
  requestId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface AdminAuditLogListRequest {
  limit?: number;
  offset?: number;
  outcome?: AdminAuditOutcome | "";
  query?: string;
}

export interface AdminAuditLogListResponse {
  items: AdminAuditLog[];
  pagination: AdminPagination;
}

export interface AdminHealthSummary {
  overallStatus: string;
  databaseStatus: string;
  connectionStatus: string;
  recentErrorCount: number;
  recentWarningCount: number;
  lastCheckedAt: string;
  latestSyncStatus: string | null;
  latestSyncFinishedAt: string | null;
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
  syncMode: string;
  latestRun: ScryfallSyncRunSummary | null;
}

export interface AdminMidseasonImportFiles {
  matches: File;
  players: File;
  season: File;
  seasonSets: File;
}

export interface AdminImportError {
  code: string;
  file: string;
  message: string;
  row: number | null;
}

export interface AdminMidseasonImportPreview {
  aggregates: Record<string, number>;
  digest: string;
  errors: AdminImportError[];
  isValid: boolean;
}

export interface AdminMidseasonImportPlayer {
  displayName: string;
  importPlayerId: string;
  isMapped: boolean;
  isPlaceholder: boolean;
  participantId: string;
  playerKey: string;
  poolUploaded: boolean;
  poolUploadedAt: string | null;
}

export interface AdminMidseasonImportStatus {
  canFinalize: boolean;
  createdAt: string;
  finalizedAt: string | null;
  importId: string;
  playerCount: number;
  players: AdminMidseasonImportPlayer[];
  poolPendingCount: number;
  poolUploadedCount: number;
  seasonId: string;
  seasonName: string;
  status: string;
}

export interface AdminMidseasonImportPoolPreview {
  diff: Record<string, number>;
  digest: string;
  errors: AdminImportError[];
  isValid: boolean;
  totalQuantity: number;
}

export interface AdminMidseasonImportApplyResult {
  importId: string;
  seasonId: string;
  status: string;
}

export interface AdminMidseasonImportPoolApplyResult {
  diff: Record<string, number>;
  digest: string;
  idempotent: boolean;
}

export interface AdminConfirmedImportActionResult {
  idempotent?: boolean;
  importId: string;
  seasonId: string;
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

export async function createAdminRbacRole(payload: AdminCreateRolePayload): Promise<AdminRole> {
  const response = await apiFetch<unknown>("/admin/rbac/roles", {
    body: {
      description: payload.description ?? null,
      display_name: payload.displayName,
      slug: payload.slug
    },
    method: "POST"
  });
  return normalizeRoleEnvelope(response);
}

export async function deleteAdminRbacRole(roleSlug: string): Promise<void> {
  await apiFetch<unknown>(`/admin/rbac/roles/${encodeURIComponent(roleSlug)}`, {
    method: "DELETE"
  });
}

export async function grantAdminRbacRolePermission(
  roleSlug: string,
  permissionKey: string
): Promise<AdminRole> {
  const response = await apiFetch<unknown>(
    `/admin/rbac/roles/${encodeURIComponent(roleSlug)}/permissions`,
    {
      body: { permission_key: permissionKey },
      method: "POST"
    }
  );
  return normalizeRoleEnvelope(response);
}

export async function revokeAdminRbacRolePermission(
  roleSlug: string,
  permissionKey: string
): Promise<AdminRole> {
  const response = await apiFetch<unknown>(
    `/admin/rbac/roles/${encodeURIComponent(roleSlug)}/permissions/${encodeURIComponent(permissionKey)}`,
    { method: "DELETE" }
  );
  return normalizeRoleEnvelope(response);
}

export async function listAdminMembers(
  request: AdminMemberListRequest = {}
): Promise<AdminMemberListResponse> {
  const params = new URLSearchParams();
  params.set("limit", String(request.limit ?? 25));
  params.set("offset", String(request.offset ?? 0));
  if (request.query?.trim()) {
    params.set("query", request.query.trim());
  }
  const response = await apiFetch<unknown>(`/admin/members?${params.toString()}`);
  const body = requireRecord(response, INVALID_ADMIN_MEMBER_RESPONSE);
  return {
    items: readArray(
      body,
      "items",
      normalizeAdminMemberSummary,
      INVALID_ADMIN_MEMBER_RESPONSE
    ),
    pagination: normalizePagination(body.pagination, INVALID_ADMIN_MEMBER_RESPONSE)
  };
}

// The member route caps limit at 100.
export async function loadAllAdminMembers(query?: string): Promise<AdminMemberSummary[]> {
  const members: AdminMemberSummary[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const page = await listAdminMembers({ limit: 100, offset, query });
    members.push(...page.items);
    hasMore = page.pagination.hasMore;
    offset += page.pagination.limit || 100;
  }

  return members;
}

export async function sendAdminAccountInvite(email: string): Promise<AdminAccountInviteResponse> {
  const response = await apiFetch<unknown>("/admin/account-invites", {
    body: { email },
    method: "POST"
  });
  const body = requireRecord(response, INVALID_ADMIN_MEMBER_RESPONSE);
  return {
    email: readString(body, "email", INVALID_ADMIN_MEMBER_RESPONSE),
    expiresAt: readString(body, "expires_at", INVALID_ADMIN_MEMBER_RESPONSE),
    message: readString(body, "message", INVALID_ADMIN_MEMBER_RESPONSE)
  };
}


export async function deleteAdminAccountInvite(userId: string): Promise<void> {
  await apiFetch<unknown>(`/admin/account-invites/${encodeURIComponent(userId)}`, {
    method: "DELETE"
  });
}

export async function grantAdminMemberRole(
  userId: string,
  roleSlug: string
): Promise<AdminMemberRolesResponse> {
  const response = await apiFetch<unknown>(
    `/admin/members/${encodeURIComponent(userId)}/roles`,
    {
      body: { role_slug: roleSlug },
      method: "POST"
    }
  );
  return normalizeAdminMemberRoles(response);
}

export async function revokeAdminMemberRole(
  userId: string,
  roleSlug: string
): Promise<AdminMemberRolesResponse> {
  const response = await apiFetch<unknown>(
    `/admin/members/${encodeURIComponent(userId)}/roles/${encodeURIComponent(roleSlug)}`,
    { method: "DELETE" }
  );
  return normalizeAdminMemberRoles(response);
}

export async function listAdminAuditLogs(
  request: AdminAuditLogListRequest = {}
): Promise<AdminAuditLogListResponse> {
  const params = new URLSearchParams();
  params.set("limit", String(request.limit ?? 25));
  params.set("offset", String(request.offset ?? 0));
  if (request.outcome) {
    params.set("outcome", request.outcome);
  }
  if (request.query?.trim()) {
    params.set("query", request.query.trim());
  }
  const response = await apiFetch<unknown>(`/admin/audit-logs?${params.toString()}`);
  const body = requireRecord(response, INVALID_ADMIN_AUDIT_RESPONSE);
  return {
    items: readArray(body, "items", normalizeAdminAuditLog, INVALID_ADMIN_AUDIT_RESPONSE),
    pagination: normalizePagination(body.pagination, INVALID_ADMIN_AUDIT_RESPONSE)
  };
}

export async function loadAdminHealth(): Promise<AdminHealthSummary> {
  const response = await apiFetch<unknown>("/admin/health");
  const body = requireRecord(response, INVALID_ADMIN_HEALTH_RESPONSE);
  return {
    overallStatus: readString(body, "overall_status", INVALID_ADMIN_HEALTH_RESPONSE),
    databaseStatus: readString(body, "database_status", INVALID_ADMIN_HEALTH_RESPONSE),
    connectionStatus: readString(body, "connection_status", INVALID_ADMIN_HEALTH_RESPONSE),
    recentErrorCount: readNumber(body, "recent_error_count", INVALID_ADMIN_HEALTH_RESPONSE),
    recentWarningCount: readNumber(body, "recent_warning_count", INVALID_ADMIN_HEALTH_RESPONSE),
    lastCheckedAt: readString(body, "last_checked_at", INVALID_ADMIN_HEALTH_RESPONSE),
    latestSyncStatus: readNullableString(body, "latest_sync_status"),
    latestSyncFinishedAt: readNullableString(body, "latest_sync_finished_at")
  };
}

export async function loadScryfallSyncStatus(): Promise<ScryfallSyncStatus> {
  const response = await apiFetch<unknown>("/admin/scryfall-sync");
  return normalizeScryfallSyncStatus(response);
}

export async function triggerScryfallSync(): Promise<void> {
  // 202 with no body: the sync runs in the background; poll loadScryfallSyncStatus for the result.
  await apiFetch<unknown>("/admin/scryfall-sync", { method: "POST" });
}

export async function previewMidseasonImport(
  files: AdminMidseasonImportFiles
): Promise<AdminMidseasonImportPreview> {
  const response = await apiFetch<unknown>("/admin/midseason-import/preview", {
    body: buildMidseasonImportFormData(files),
    method: "POST"
  });
  return normalizeMidseasonImportPreview(response);
}

export async function applyMidseasonImport(
  files: AdminMidseasonImportFiles,
  digest: string
): Promise<AdminMidseasonImportApplyResult> {
  const response = await apiFetch<unknown>("/admin/midseason-import/apply", {
    body: buildMidseasonImportFormData(files),
    headers: { "X-Import-Digest": digest },
    method: "POST"
  });
  const body = requireRecord(response, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    importId: readString(body, "import_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    seasonId: readString(body, "season_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    status: readString(body, "status", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

export async function loadMidseasonImportStatus(
  importId: string
): Promise<AdminMidseasonImportStatus> {
  const response = await apiFetch<unknown>(
    `/admin/midseason-import/${encodeURIComponent(importId)}/status`
  );
  return normalizeMidseasonImportStatus(response);
}

export async function previewMidseasonImportPool(
  importPlayerId: string,
  file: File
): Promise<AdminMidseasonImportPoolPreview> {
  const response = await apiFetch<unknown>(
    `/admin/midseason-import/players/${encodeURIComponent(importPlayerId)}/pool/preview`,
    { body: file, method: "POST" }
  );
  return normalizeMidseasonImportPoolPreview(response);
}

export async function applyMidseasonImportPool(
  importPlayerId: string,
  file: File,
  digest: string
): Promise<AdminMidseasonImportPoolApplyResult> {
  const response = await apiFetch<unknown>(
    `/admin/midseason-import/players/${encodeURIComponent(importPlayerId)}/pool/apply`,
    { body: file, headers: { "X-Import-Digest": digest }, method: "POST" }
  );
  const body = requireRecord(response, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    diff: readNumberRecord(body, "diff", INVALID_MIDSEASON_IMPORT_RESPONSE),
    digest: readString(body, "digest", INVALID_MIDSEASON_IMPORT_RESPONSE),
    idempotent: readBoolean(body, "idempotent", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

export async function mapMidseasonImportPlaceholder(
  importPlayerId: string,
  targetUserId: string
): Promise<{ idempotent: boolean; importPlayerId: string; targetUserId: string }> {
  const response = await apiFetch<unknown>(
    `/admin/midseason-import/players/${encodeURIComponent(importPlayerId)}/map`,
    { body: { confirmed: true, target_user_id: targetUserId }, method: "POST" }
  );
  const body = requireRecord(response, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    idempotent: readBoolean(body, "idempotent", INVALID_MIDSEASON_IMPORT_RESPONSE),
    importPlayerId: readString(body, "import_player_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    targetUserId: readString(body, "target_user_id", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

export async function discardMidseasonImport(
  importId: string
): Promise<AdminConfirmedImportActionResult> {
  return confirmMidseasonImportAction(importId, "discard");
}

export async function finalizeMidseasonImport(
  importId: string
): Promise<AdminConfirmedImportActionResult> {
  return confirmMidseasonImportAction(importId, "finalize");
}

function normalizeScryfallSyncStatus(response: unknown): ScryfallSyncStatus {
  const body = requireRecord(response, INVALID_SCRYFALL_RESPONSE);
  return {
    isRunning: body.is_running === true,
    syncMode: readString(body, "sync_mode", INVALID_SCRYFALL_RESPONSE),
    latestRun: body.latest_run === null ? null : normalizeRun(body.latest_run)
  };
}

function buildMidseasonImportFormData(files: AdminMidseasonImportFiles): FormData {
  const formData = new FormData();
  formData.append("season", files.season);
  formData.append("season_sets", files.seasonSets);
  formData.append("players", files.players);
  formData.append("matches", files.matches);
  return formData;
}

function normalizeMidseasonImportPreview(response: unknown): AdminMidseasonImportPreview {
  const body = requireRecord(response, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    aggregates: readNumberRecord(body, "aggregates", INVALID_MIDSEASON_IMPORT_RESPONSE),
    digest: readString(body, "digest", INVALID_MIDSEASON_IMPORT_RESPONSE),
    errors: readArray(body, "errors", normalizeImportError, INVALID_MIDSEASON_IMPORT_RESPONSE),
    isValid: readBoolean(body, "is_valid", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

function normalizeMidseasonImportStatus(response: unknown): AdminMidseasonImportStatus {
  const body = requireRecord(response, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    canFinalize: readBoolean(body, "can_finalize", INVALID_MIDSEASON_IMPORT_RESPONSE),
    createdAt: readString(body, "created_at", INVALID_MIDSEASON_IMPORT_RESPONSE),
    finalizedAt: readNullableString(body, "finalized_at"),
    importId: readString(body, "import_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    playerCount: readNumber(body, "player_count", INVALID_MIDSEASON_IMPORT_RESPONSE),
    players: readArray(body, "players", normalizeMidseasonImportPlayer, INVALID_MIDSEASON_IMPORT_RESPONSE),
    poolPendingCount: readNumber(body, "pool_pending_count", INVALID_MIDSEASON_IMPORT_RESPONSE),
    poolUploadedCount: readNumber(body, "pool_uploaded_count", INVALID_MIDSEASON_IMPORT_RESPONSE),
    seasonId: readString(body, "season_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    seasonName: readString(body, "season_name", INVALID_MIDSEASON_IMPORT_RESPONSE),
    status: readString(body, "status", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

function normalizeMidseasonImportPlayer(value: unknown): AdminMidseasonImportPlayer {
  const player = requireRecord(value, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    displayName: readString(player, "display_name", INVALID_MIDSEASON_IMPORT_RESPONSE),
    importPlayerId: readString(player, "import_player_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    isMapped: readBoolean(player, "is_mapped", INVALID_MIDSEASON_IMPORT_RESPONSE),
    isPlaceholder: readBoolean(player, "is_placeholder", INVALID_MIDSEASON_IMPORT_RESPONSE),
    participantId: readString(player, "participant_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    playerKey: readString(player, "player_key", INVALID_MIDSEASON_IMPORT_RESPONSE),
    poolUploaded: readBoolean(player, "pool_uploaded", INVALID_MIDSEASON_IMPORT_RESPONSE),
    poolUploadedAt: readNullableString(player, "pool_uploaded_at")
  };
}

function normalizeMidseasonImportPoolPreview(response: unknown): AdminMidseasonImportPoolPreview {
  const body = requireRecord(response, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    diff: readNumberRecord(body, "diff", INVALID_MIDSEASON_IMPORT_RESPONSE),
    digest: readString(body, "digest", INVALID_MIDSEASON_IMPORT_RESPONSE),
    errors: readArray(body, "errors", normalizeImportError, INVALID_MIDSEASON_IMPORT_RESPONSE),
    isValid: readBoolean(body, "is_valid", INVALID_MIDSEASON_IMPORT_RESPONSE),
    totalQuantity: readNumber(body, "total_quantity", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

function normalizeImportError(value: unknown): AdminImportError {
  const error = requireRecord(value, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    code: readString(error, "code", INVALID_MIDSEASON_IMPORT_RESPONSE),
    file: readString(error, "file", INVALID_MIDSEASON_IMPORT_RESPONSE),
    message: readString(error, "message", INVALID_MIDSEASON_IMPORT_RESPONSE),
    row: readNullableNumber(error, "row", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

async function confirmMidseasonImportAction(
  importId: string,
  action: "discard" | "finalize"
): Promise<AdminConfirmedImportActionResult> {
  const response = await apiFetch<unknown>(
    `/admin/midseason-import/${encodeURIComponent(importId)}/${action}`,
    { body: { confirmed: true }, method: "POST" }
  );
  const body = requireRecord(response, INVALID_MIDSEASON_IMPORT_RESPONSE);
  return {
    idempotent: action === "finalize" ? readBoolean(body, "idempotent", INVALID_MIDSEASON_IMPORT_RESPONSE) : undefined,
    importId: readString(body, "import_id", INVALID_MIDSEASON_IMPORT_RESPONSE),
    seasonId: readString(body, "season_id", INVALID_MIDSEASON_IMPORT_RESPONSE)
  };
}

function normalizeRoleEnvelope(response: unknown): AdminRole {
  const body = requireRecord(response, INVALID_RBAC_RESPONSE);
  return normalizeAdminRole(body.role);
}

function normalizeAdminMemberSummary(value: unknown): AdminMemberSummary {
  const member = requireRecord(value, INVALID_ADMIN_MEMBER_RESPONSE);
  return {
    id: readString(member, "id", INVALID_ADMIN_MEMBER_RESPONSE),
    username: readString(member, "username", INVALID_ADMIN_MEMBER_RESPONSE),
    displayName: readNullableString(member, "display_name"),
    status: readString(member, "status", INVALID_ADMIN_MEMBER_RESPONSE),
    emailVerified: readBoolean(member, "email_verified", INVALID_ADMIN_MEMBER_RESPONSE),
    pendingInvite: readBoolean(member, "pending_invite", INVALID_ADMIN_MEMBER_RESPONSE),
    inviteEmail: readNullableString(member, "invite_email"),
    lastLoginAt: readNullableString(member, "last_login_at"),
    createdAt: readNullableString(member, "created_at"),
    roles: readStringArray(member, "roles", INVALID_ADMIN_MEMBER_RESPONSE),
    effectivePermissions: readStringArray(
      member,
      "effective_permissions",
      INVALID_ADMIN_MEMBER_RESPONSE
    )
  };
}

function normalizeAdminMemberRoles(response: unknown): AdminMemberRolesResponse {
  const body = requireRecord(response, INVALID_ADMIN_MEMBER_RESPONSE);
  return {
    userId: readString(body, "user_id", INVALID_ADMIN_MEMBER_RESPONSE),
    roles: readStringArray(body, "roles", INVALID_ADMIN_MEMBER_RESPONSE)
  };
}

function normalizeAdminAuditLog(value: unknown): AdminAuditLog {
  const auditLog = requireRecord(value, INVALID_ADMIN_AUDIT_RESPONSE);
  const metadata = auditLog.metadata;
  return {
    id: readString(auditLog, "id", INVALID_ADMIN_AUDIT_RESPONSE),
    action: readString(auditLog, "action", INVALID_ADMIN_AUDIT_RESPONSE),
    outcome: readAuditOutcome(auditLog, "outcome"),
    actorUserId: readNullableString(auditLog, "actor_user_id"),
    resourceType: readNullableString(auditLog, "resource_type"),
    resourceId: readNullableString(auditLog, "resource_id"),
    seasonId: readNullableString(auditLog, "season_id"),
    requestId: readNullableString(auditLog, "request_id"),
    metadata: isRecord(metadata) ? metadata : {},
    createdAt: readString(auditLog, "created_at", INVALID_ADMIN_AUDIT_RESPONSE)
  };
}

function normalizePagination(value: unknown, errorMessage: string): AdminPagination {
  const pagination = requireRecord(value, errorMessage);
  return {
    hasMore: readBoolean(pagination, "has_more", errorMessage),
    limit: readNumber(pagination, "limit", errorMessage),
    offset: readNumber(pagination, "offset", errorMessage)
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

function readNumber(
  value: Record<string, unknown>,
  field: string,
  errorMessage = INVALID_SCRYFALL_RESPONSE
): number {
  const fieldValue = value[field];
  if (typeof fieldValue !== "number") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readNullableNumber(
  value: Record<string, unknown>,
  field: string,
  errorMessage: string
): number | null {
  const fieldValue = value[field];
  if (fieldValue === null) {
    return null;
  }
  if (typeof fieldValue !== "number") {
    throw new Error(errorMessage);
  }
  return fieldValue;
}

function readNumberRecord(
  value: Record<string, unknown>,
  field: string,
  errorMessage: string
): Record<string, number> {
  const fieldValue = requireRecord(value[field], errorMessage);
  if (Object.values(fieldValue).some((item) => typeof item !== "number")) {
    throw new Error(errorMessage);
  }
  return fieldValue as Record<string, number>;
}

function readBoolean(
  value: Record<string, unknown>,
  field: string,
  errorMessage = INVALID_RBAC_RESPONSE
): boolean {
  const fieldValue = value[field];
  if (typeof fieldValue !== "boolean") {
    throw new Error(errorMessage);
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

function readAuditOutcome(
  value: Record<string, unknown>,
  field: string
): AdminAuditOutcome {
  const fieldValue = value[field];
  if (fieldValue === "denied" || fieldValue === "failed" || fieldValue === "succeeded") {
    return fieldValue;
  }
  throw new Error(INVALID_ADMIN_AUDIT_RESPONSE);
}
