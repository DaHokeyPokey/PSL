import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createAdminRbacRole,
  deleteAdminAccountInvite,
  deleteAdminRbacRole,
  grantAdminRbacRolePermission,
  grantAdminMemberRole,
  listAdminAuditLogs,
  listAdminMembers,
  loadAllAdminMembers,
  loadAdminRbacPermissions,
  loadAdminRbacRoles,
  loadAdminHealth,
  loadMidseasonImportStatus,
  loadScryfallSyncStatus,
  mapMidseasonImportPlaceholder,
  previewMidseasonImport,
  previewMidseasonImportPool,
  revokeAdminRbacRolePermission,
  revokeAdminMemberRole,
  sendAdminAccountInvite,
  triggerScryfallSync,
  applyMidseasonImport,
  applyMidseasonImportPool,
  discardMidseasonImport,
  finalizeMidseasonImport
} from "../../src/api/admin";

const originalFetch = globalThis.fetch;

function jsonResponse(body: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    headers: { "Content-Type": "application/json" },
    ...init
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Admin API", () => {
  it("loads Admin RBAC roles from the existing endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        roles: [
          {
            id: "role-1",
            slug: "commissioner",
            display_name: "Commissioner",
            description: "Runs seasons.",
            is_protected: false,
            is_system: true,
            is_default: false,
            is_admin_role: false,
            deleted_at: null,
            permissions: ["season_settings.write"]
          }
        ]
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const response = await loadAdminRbacRoles();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/rbac/roles",
      expect.objectContaining({ credentials: "include" })
    );
    expect(response.roles[0]).toEqual(
      expect.objectContaining({
        displayName: "Commissioner",
        permissions: ["season_settings.write"],
        slug: "commissioner"
      })
    );
  });

  it("loads Admin RBAC permissions from the existing endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        permissions: [
          {
            id: "permission-1",
            module_name: "role_management",
            action: "read",
            permission_key: "role_management.read",
            display_name: "Role Management Read",
            description: "View roles.",
            is_wildcard: false,
            is_admin_only: true,
            is_assignable: true
          }
        ]
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const response = await loadAdminRbacPermissions();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/rbac/permissions",
      expect.objectContaining({ credentials: "include" })
    );
    expect(response.permissions[0]).toEqual(
      expect.objectContaining({
        displayName: "Role Management Read",
        isAdminOnly: true,
        permissionKey: "role_management.read"
      })
    );
  });

  it("creates custom Admin roles through the existing RBAC endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        role: {
          id: "role-2",
          slug: "scorekeeper",
          display_name: "Scorekeeper",
          description: "Records results.",
          is_protected: false,
          is_system: false,
          is_default: false,
          is_admin_role: false,
          deleted_at: null,
          permissions: []
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const role = await createAdminRbacRole({
      description: "Records results.",
      displayName: "Scorekeeper",
      slug: "scorekeeper"
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/rbac/roles",
      expect.objectContaining({
        body: JSON.stringify({
          description: "Records results.",
          display_name: "Scorekeeper",
          slug: "scorekeeper"
        }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(role.slug).toBe("scorekeeper");
  });

  it("grants and revokes role permissions through existing RBAC endpoints", async () => {
    const roleEnvelope = {
      role: {
        id: "role-2",
        slug: "scorekeeper",
        display_name: "Scorekeeper",
        description: null,
        is_protected: false,
        is_system: false,
        is_default: false,
        is_admin_role: false,
        deleted_at: null,
        permissions: ["results.write"]
      }
    };
    const fetchMock = vi.fn(async () => jsonResponse(roleEnvelope));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await grantAdminRbacRolePermission("scorekeeper", "results.write");
    await revokeAdminRbacRolePermission("scorekeeper", "results.write");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/admin/rbac/roles/scorekeeper/permissions",
      expect.objectContaining({
        body: JSON.stringify({ permission_key: "results.write" }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/admin/rbac/roles/scorekeeper/permissions/results.write",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("deletes custom roles through the existing RBAC endpoint", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await deleteAdminRbacRole("scorekeeper");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/rbac/roles/scorekeeper",
      expect.objectContaining({
        credentials: "include",
        method: "DELETE"
      })
    );
  });

  it("sends account invites through the Admin endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          email: "new-player@example.test",
          expires_at: "2026-05-30T13:00:00Z",
          message: "Signup invite sent."
        },
        { status: 202 }
      )
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const response = await sendAdminAccountInvite("New-Player@Example.Test");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/account-invites",
      expect.objectContaining({
        body: JSON.stringify({ email: "New-Player@Example.Test" }),
        credentials: "include",
        method: "POST"
      })
    );
    expect(response).toEqual({
      email: "new-player@example.test",
      expiresAt: "2026-05-30T13:00:00Z",
      message: "Signup invite sent."
    });
  });

  it("deletes a pending signup invite through the Admin endpoint", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await deleteAdminAccountInvite("user-9");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/account-invites/user-9",
      expect.objectContaining({ credentials: "include", method: "DELETE" })
    );
  });

  it("loads safe Admin member summaries", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "user-1",
            username: "player",
            display_name: "Player",
            status: "active",
            email_verified: true,
            pending_invite: false,
            invite_email: null,
            last_login_at: null,
            created_at: "2026-07-04T12:00:00Z",
            roles: ["member"],
            effective_permissions: ["season_vault.read"]
          }
        ],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const response = await listAdminMembers({ query: "player" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/members?limit=25&offset=0&query=player",
      expect.objectContaining({ credentials: "include" })
    );
    expect(response.items[0]).toEqual(
      expect.objectContaining({
        emailVerified: true,
        pendingInvite: false,
        inviteEmail: null,
        roles: ["member"],
        username: "player"
      })
    );
  });

  it("loads every Admin member across pages", async () => {
    const member = (id: string) => ({
      id,
      username: id,
      display_name: id,
      status: "active",
      email_verified: true,
      pending_invite: false,
      invite_email: null,
      last_login_at: null,
      created_at: "2026-07-04T12:00:00Z",
      roles: ["member"],
      effective_permissions: []
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ items: [member("user-1")], pagination: { limit: 100, offset: 0, has_more: true } })
      )
      .mockResolvedValueOnce(
        jsonResponse({ items: [member("user-2")], pagination: { limit: 100, offset: 100, has_more: false } })
      );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const members = await loadAllAdminMembers("player");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/admin/members?limit=100&offset=100&query=player",
      expect.objectContaining({ credentials: "include" })
    );
    expect(members.map((item) => item.id)).toEqual(["user-1", "user-2"]);
  });

  it("assigns and removes member roles through Admin endpoints", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ user_id: "user-1", roles: ["member", "scorekeeper"] })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await grantAdminMemberRole("user-1", "scorekeeper");
    await revokeAdminMemberRole("user-1", "scorekeeper");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/admin/members/user-1/roles",
      expect.objectContaining({
        body: JSON.stringify({ role_slug: "scorekeeper" }),
        method: "POST"
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/admin/members/user-1/roles/scorekeeper",
      expect.objectContaining({ method: "DELETE" })
    );
  });

  it("loads safe Admin audit logs", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        items: [
          {
            id: "audit-1",
            action: "role.user_role_grant",
            outcome: "succeeded",
            actor_user_id: "user-1",
            resource_type: "user",
            resource_id: "user-2",
            season_id: null,
            request_id: "request-1",
            metadata: { role: "scorekeeper" },
            created_at: "2026-07-04T12:00:00Z"
          }
        ],
        pagination: { limit: 25, offset: 0, has_more: false }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const response = await listAdminAuditLogs({ outcome: "succeeded", query: "role" });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/audit-logs?limit=25&offset=0&outcome=succeeded&query=role",
      expect.objectContaining({ credentials: "include" })
    );
    expect(response.items[0]).toEqual(
      expect.objectContaining({
        action: "role.user_role_grant",
        metadata: { role: "scorekeeper" },
        outcome: "succeeded"
      })
    );
  });

  it("loads safe Admin health summary", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        overall_status: "healthy",
        database_status: "healthy",
        connection_status: "connected",
        recent_error_count: 0,
        recent_warning_count: 1,
        last_checked_at: "2026-07-04T12:00:00Z",
        latest_sync_status: "succeeded",
        latest_sync_finished_at: "2026-07-04T11:00:00Z"
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const response = await loadAdminHealth();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/health",
      expect.objectContaining({ credentials: "include" })
    );
    expect(response.overallStatus).toBe("healthy");
    expect(response.recentWarningCount).toBe(1);
  });

  it("loads safe Scryfall sync status from the Admin endpoint", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        is_running: false,
        sync_mode: "manual",
        latest_run: {
          id: "run-1",
          status: "succeeded",
          started_at: "2026-05-25T12:00:00Z",
          finished_at: "2026-05-25T12:02:00Z",
          sets_seen_count: 2,
          sets_upserted_count: 2,
          sets_failed_count: 0,
          cards_seen_count: 5,
          cards_upserted_count: 5,
          cards_failed_count: 0,
          safe_error_summary: null
        }
      })
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const status = await loadScryfallSyncStatus();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/scryfall-sync",
      expect.objectContaining({ credentials: "include" })
    );
    expect(status.syncMode).toBe("manual");
    expect(status.latestRun?.status).toBe("succeeded");
    expect(status.latestRun?.cardsSeenCount).toBe(5);
  });

  it("starts the manual Scryfall sync through the Admin endpoint", async () => {
    // The sync now runs in the background: the endpoint answers 202 with no body.
    const fetchMock = vi.fn(async () => new Response(null, { status: 202 }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    await expect(triggerScryfallSync()).resolves.toBeUndefined();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/admin/scryfall-sync",
      expect.objectContaining({
        credentials: "include",
        method: "POST"
      })
    );
  });

  it("drives the complete typed midseason import workflow", async () => {
    const importId = "import-1";
    const importPlayerId = "player-1";
    const targetUserId = "user-2";
    const mainFiles = {
      matches: new File(["matches"], "matches.csv", { type: "text/csv" }),
      players: new File(["players"], "players.csv", { type: "text/csv" }),
      season: new File(["season"], "season.csv", { type: "text/csv" }),
      seasonSets: new File(["sets"], "season_sets.csv", { type: "text/csv" })
    };
    const poolFile = new File(["set_code,collector_number,quantity\nfdn,1,4\n"], "card_pool.csv", {
      type: "text/csv"
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ digest: "a".repeat(64), is_valid: true, aggregates: { player_count: 1 }, errors: [] })
      )
      .mockResolvedValueOnce(
        jsonResponse({ import_id: importId, season_id: "season-1", status: "awaiting_pools" })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          import_id: importId,
          season_id: "season-1",
          season_name: "Synthetic League",
          status: "awaiting_pools",
          player_count: 1,
          pool_uploaded_count: 0,
          pool_pending_count: 1,
          can_finalize: false,
          players: [
            {
              import_player_id: importPlayerId,
              participant_id: "participant-1",
              player_key: "player-1",
              display_name: "Player One",
              is_placeholder: true,
              is_mapped: false,
              pool_uploaded: false,
              pool_uploaded_at: null
            }
          ],
          created_at: "2026-07-11T12:00:00Z",
          finalized_at: null
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          digest: "b".repeat(64),
          is_valid: true,
          diff: { added: 1, changed: 0, removed: 0 },
          total_quantity: 4,
          errors: []
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({ digest: "b".repeat(64), diff: { added: 1, changed: 0, removed: 0 }, idempotent: false })
      )
      .mockResolvedValueOnce(
        jsonResponse({ import_player_id: importPlayerId, target_user_id: targetUserId, idempotent: false })
      )
      .mockResolvedValueOnce(jsonResponse({ import_id: importId, season_id: "season-1" }))
      .mockResolvedValueOnce(jsonResponse({ import_id: importId, season_id: "season-1", idempotent: false }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const preview = await previewMidseasonImport(mainFiles);
    await applyMidseasonImport(mainFiles, preview.digest);
    const status = await loadMidseasonImportStatus(importId);
    const poolPreview = await previewMidseasonImportPool(importPlayerId, poolFile);
    await applyMidseasonImportPool(importPlayerId, poolFile, poolPreview.digest);
    await mapMidseasonImportPlaceholder(importPlayerId, targetUserId);
    await discardMidseasonImport(importId);
    await finalizeMidseasonImport(importId);

    expect(status.players[0]?.displayName).toBe("Player One");
    const mainPreviewRequest = fetchMock.mock.calls[0]?.[1] as RequestInit;
    if (!(mainPreviewRequest.body instanceof FormData)) {
      throw new Error("Main import did not submit multipart files.");
    }
    expect(mainPreviewRequest.body.get("season")).toBe(mainFiles.season);
    expect(mainPreviewRequest.body.get("season_sets")).toBe(mainFiles.seasonSets);
    expect(mainPreviewRequest.body.get("players")).toBe(mainFiles.players);
    expect(mainPreviewRequest.body.get("matches")).toBe(mainFiles.matches);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/admin/midseason-import/preview",
      expect.objectContaining({ body: expect.any(FormData), method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/admin/midseason-import/apply",
      expect.objectContaining({ headers: expect.objectContaining({ "X-Import-Digest": "a".repeat(64) }), method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      `/api/v1/admin/midseason-import/players/${importPlayerId}/pool/preview`,
      expect.objectContaining({ body: poolFile, method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      `/api/v1/admin/midseason-import/players/${importPlayerId}/map`,
      expect.objectContaining({ body: JSON.stringify({ confirmed: true, target_user_id: targetUserId }), method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      `/api/v1/admin/midseason-import/${importId}/discard`,
      expect.objectContaining({ body: JSON.stringify({ confirmed: true }), method: "POST" })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      `/api/v1/admin/midseason-import/${importId}/finalize`,
      expect.objectContaining({ body: JSON.stringify({ confirmed: true }), method: "POST" })
    );
  });
});
