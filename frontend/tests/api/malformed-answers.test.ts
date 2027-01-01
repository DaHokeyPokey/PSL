import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import * as admin from "../../src/api/admin";
import * as auth from "../../src/api/auth";
import * as cards from "../../src/api/cards";
import * as decks from "../../src/api/decks";
import * as imports from "../../src/api/imports";
import * as profile from "../../src/api/profile";
import * as sandbox from "../../src/api/sandbox";
import * as seasons from "../../src/api/seasons";
import * as vault from "../../src/api/vault";

// tests/setup.ts stands in for the sign-in sandbox status and profile loads; these tests read the real ones.
vi.unmock("../../src/api/sandbox");
vi.unmock("../../src/api/profile");

// Every reader in src/api refuses an answer that lacks what it needs, instead of turning it
// into an empty value (#950): a missing `items` list read as an empty Vault, and the next save
// set every copy to 0 (#937). The field-by-field cases for the Vault, Season Pool and Weekly
// Add readers are in profile.test.ts and vault.test.ts.

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function answer(body: unknown): void {
  globalThis.fetch = vi.fn(
    async () =>
      new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } })
  ) as unknown as typeof fetch;
}

const deckCards = [{ cardPrintingId: "card-1" }];
const file = (): File => new File(["1 Opt\n"], "cards.txt", { type: "text/plain" });
const seasonSettings: seasons.SeasonSettingsPayload = {
  selectedSetId: "set-1",
  seasonStartDate: "2027-01-03",
  weekStartDay: "sunday",
  businessTimezone: "America/New_York",
  seasonEndDate: null,
  playoffStartDate: null,
  playoffEndDate: null,
  playoffSlots: 4,
  participantLimit: 8,
  deckMinimumSize: 40,
  initialPackCount: 6,
  seasonPackCount: 3,
  maxCopiesPerCard: null
};
const result: seasons.SubmitMatchResultPayload = {
  winnerUserId: "user-1",
  playerOneGameWins: 2,
  playerTwoGameWins: 1
};
const answerPayload: seasons.AnswerMatchResultPayload = { entryVersion: "entry-1", seasonDeckId: null };

type Reader = [name: string, read: () => Promise<unknown>];

// Readers whose answer has no body to read (deletes, sign-out, switches, a file download) are
// left out, and so are the exported normalizers, which these readers run.
const readers: Reader[] = [
  ["admin.loadAdminRbacRoles", () => admin.loadAdminRbacRoles()],
  ["admin.loadAdminRbacPermissions", () => admin.loadAdminRbacPermissions()],
  ["admin.createAdminRbacRole", () => admin.createAdminRbacRole({ slug: "judge", displayName: "Judge" })],
  ["admin.grantAdminRbacRolePermission", () => admin.grantAdminRbacRolePermission("judge", "results.score")],
  ["admin.revokeAdminRbacRolePermission", () => admin.revokeAdminRbacRolePermission("judge", "results.score")],
  ["admin.listAdminMembers", () => admin.listAdminMembers()],
  ["admin.loadAllAdminMembers", () => admin.loadAllAdminMembers()],
  ["admin.sendAdminAccountInvite", () => admin.sendAdminAccountInvite("new@example.com")],
  ["admin.grantAdminMemberRole", () => admin.grantAdminMemberRole("user-1", "judge")],
  ["admin.revokeAdminMemberRole", () => admin.revokeAdminMemberRole("user-1", "judge")],
  ["admin.listAdminAuditLogs", () => admin.listAdminAuditLogs()],
  ["admin.loadAdminHealth", () => admin.loadAdminHealth()],
  ["admin.loadScryfallSyncStatus", () => admin.loadScryfallSyncStatus()],
  ["auth.loginUser", () => auth.loginUser({ identifier: "ash", password: "secret-password" })],
  [
    "auth.registerUser",
    () =>
      auth.registerUser({ inviteToken: "token", username: "Ash", password: "secret-password" })
  ],
  ["auth.verifyEmailToken", () => auth.verifyEmailToken("token")],
  ["auth.requestPasswordReset", () => auth.requestPasswordReset("ash@example.com")],
  [
    "auth.resetPasswordWithToken",
    () => auth.resetPasswordWithToken({ token: "token", password: "secret-password" })
  ],
  [
    "auth.changePassword",
    () => auth.changePassword({ currentPassword: "old-password", newPassword: "new-password" })
  ],
  ["cards.searchCards", () => cards.searchCards({ query: "opt" })],
  ["cards.searchSets", () => cards.searchSets({ query: "fdn" })],
  ["cards.searchSelectedSetCards", () => cards.searchSelectedSetCards({ query: "opt", seasonId: "season-1" })],
  ["decks.loadProfileDecks", () => decks.loadProfileDecks()],
  ["decks.loadProfileDeckCardUsage", () => decks.loadProfileDeckCardUsage("Opt")],
  ["decks.loadSeasonCardUsage", () => decks.loadSeasonCardUsage("season-1", "Opt")],
  ["decks.createProfileDeck", () => decks.createProfileDeck({ name: "Burn", minimumLegalCardCount: 60 })],
  ["decks.loadProfileDeck", () => decks.loadProfileDeck("deck-1")],
  ["decks.saveProfileDeckCards", () => decks.saveProfileDeckCards("deck-1", deckCards, null)],
  ["decks.reorderProfileDecks", () => decks.reorderProfileDecks(["deck-1"])],
  ["decks.copyProfileDeck", () => decks.copyProfileDeck("deck-1")],
  ["decks.renameProfileDeck", () => decks.renameProfileDeck("deck-1", "Burn")],
  ["decks.setProfileDeckCover", () => decks.setProfileDeckCover("deck-1", null)],
  ["decks.loadSeasonDecks", () => decks.loadSeasonDecks("season-1", "user-1")],
  ["decks.createSeasonDeck", () => decks.createSeasonDeck("season-1", { name: "Burn" })],
  ["decks.loadSeasonDeck", () => decks.loadSeasonDeck("season-1", "user-1", "deck-1")],
  ["decks.saveSeasonDeckCards", () => decks.saveSeasonDeckCards("season-1", "deck-1", deckCards, null)],
  ["decks.reorderSeasonDecks", () => decks.reorderSeasonDecks("season-1", ["deck-1"])],
  ["decks.copySeasonDeck", () => decks.copySeasonDeck("season-1", "deck-1")],
  ["decks.exportSeasonDeckToProfile", () => decks.exportSeasonDeckToProfile("season-1", "deck-1")],
  ["decks.renameSeasonDeck", () => decks.renameSeasonDeck("season-1", "deck-1", "Burn")],
  ["decks.setSeasonDeckCover", () => decks.setSeasonDeckCover("season-1", "deck-1", null)],
  ["decks.checkProfileDeckOwnership", () => decks.checkProfileDeckOwnership([{ cardPrintingId: "card-1", quantity: 1 }])],
  [
    "decks.checkSeasonDeckOwnership",
    () => decks.checkSeasonDeckOwnership("season-1", [{ cardPrintingId: "card-1", quantity: 1 }])
  ],
  ["imports.previewImportText", () => imports.previewImportText("profile_vault", "1 Opt")],
  ["imports.previewImportFile", () => imports.previewImportFile("profile_vault", file())],
  [
    "imports.commitImportToProfileVault",
    () => imports.commitImportToProfileVault([{ lineNumber: 1, cardPrintingId: "card-1", quantity: 1 }])
  ],
  [
    "imports.commitImportToProfileDeck",
    () =>
      imports.commitImportToProfileDeck({
        minimumLegalCardCount: 60,
        name: "Burn",
        rows: [{ lineNumber: 1, cardPrintingId: "card-1", quantity: 1, section: "mainboard" }]
      })
  ],
  ["profile.loadProfile", () => profile.loadProfile()],
  ["profile.loadProfileSeason", () => profile.loadProfileSeason("season-1")],
  ["profile.loadProfileSeasonDecks", () => profile.loadProfileSeasonDecks()],
  ["profile.loadSignInProfile", () => profile.loadSignInProfile()],
  ["profile.updateProfile", () => profile.updateProfile({ username: "Ash" })],
  ["profile.loadProfileVault", () => profile.loadProfileVault()],
  ["profile.saveProfileVault", () => profile.saveProfileVault([], "version-1")],
  ["profile.uploadProfileAvatar", () => profile.uploadProfileAvatar(new File(["x"], "me.png", { type: "image/png" }))],
  ["profile.removeProfileAvatar", () => profile.removeProfileAvatar()],
  ["sandbox.loadSandboxStatus", () => sandbox.loadSandboxStatus()],
  ["sandbox.updateSandboxClock", () => sandbox.updateSandboxClock({ reset: true })],
  ["sandbox.completeSandboxWeek", () => sandbox.completeSandboxWeek("season-1", true)],
  ["seasons.loadCommissionerDashboard", () => seasons.loadCommissionerDashboard()],
  ["seasons.loadCreateSeasonDefaults", () => seasons.loadCreateSeasonDefaults()],
  ["seasons.listCommissionerDraftSeasons", () => seasons.listCommissionerDraftSeasons()],
  ["seasons.loadAllCommissionerDraftSeasons", () => seasons.loadAllCommissionerDraftSeasons()],
  ["seasons.listCommissionerUpcomingSeasons", () => seasons.listCommissionerUpcomingSeasons()],
  ["seasons.loadSeason", () => seasons.loadSeason("season-1")],
  ["seasons.createSeason", () => seasons.createSeason({ ...seasonSettings, name: "Friday Sealed" })],
  [
    "seasons.updateSeasonDraft",
    () =>
      seasons.updateSeasonDraft(
        "season-1",
        { ...seasonSettings, name: "Friday Sealed" },
        "2026-12-31T00:00:00+00:00"
      )
  ],
  [
    "seasons.updateSeasonSettings",
    () => seasons.updateSeasonSettings("season-1", seasonSettings, "2026-12-31T00:00:00+00:00")
  ],
  ["seasons.publishSeason", () => seasons.publishSeason("season-1")],
  ["seasons.archiveSeason", () => seasons.archiveSeason("season-1")],
  ["seasons.finishCatchUp", () => seasons.finishCatchUp("season-1")],
  ["seasons.loadCatchUpStatus", () => seasons.loadCatchUpStatus("season-1")],
  ["seasons.saveSeasonRules", () => seasons.saveSeasonRules("season-1", "Be kind.", "")],
  ["seasons.listSeasonRulesVersions", () => seasons.listSeasonRulesVersions("season-1")],
  ["seasons.loadSeasonRulesVersionText", () => seasons.loadSeasonRulesVersionText("season-1", "version-1")],
  ["seasons.listSeasonRulesCopySources", () => seasons.listSeasonRulesCopySources()],
  ["seasons.loadCurrentSeasonRulesText", () => seasons.loadCurrentSeasonRulesText("season-1")],
  ["seasons.loadSeasonSchedule", () => seasons.loadSeasonSchedule("season-1")],
  ["seasons.generateDraftSchedule", () => seasons.generateDraftSchedule("season-1")],
  ["seasons.shuffleDraftSchedule", () => seasons.shuffleDraftSchedule("season-1")],
  ["seasons.validateDraftSchedule", () => seasons.validateDraftSchedule("season-1")],
  ["seasons.publishSeasonSchedule", () => seasons.publishSeasonSchedule("season-1")],
  ["seasons.setScheduleMainTable", () => seasons.setScheduleMainTable("season-1", "match-1", true)],
  ["seasons.setScheduleAgreedTime", () => seasons.setScheduleAgreedTime("season-1", "match-1", null, null)],
  [
    "seasons.editPublishedMatch",
    () =>
      seasons.editPublishedMatch("season-1", "match-1", {
        roundNumber: 1,
        playerOneUserId: "user-1",
        playerTwoUserId: "user-2"
      })
  ],
  ["seasons.loadMatchResultState", () => seasons.loadMatchResultState("season-1", "match-1")],
  ["seasons.loadMatchResult", () => seasons.loadMatchResult("season-1", "match-1")],
  ["seasons.submitMatchResult", () => seasons.submitMatchResult("season-1", "match-1", result)],
  [
    "seasons.editMatchResult",
    () => seasons.editMatchResult("season-1", "match-1", { ...result, entryVersion: "entry-1" })
  ],
  ["seasons.confirmMatchResult", () => seasons.confirmMatchResult("season-1", "match-1", answerPayload)],
  [
    "seasons.disputeMatchResult",
    () => seasons.disputeMatchResult("season-1", "match-1", { ...answerPayload, note: "Not my score." })
  ],
  [
    "seasons.resolveMatchResult",
    () => seasons.resolveMatchResult("season-1", "match-1", { submissionId: "submission-1" })
  ],
  ["seasons.forfeitMatch", () => seasons.forfeitMatch("season-1", "match-1", { winnerUserId: "user-1" })],
  ["seasons.withdrawMatchResult", () => seasons.withdrawMatchResult("season-1", "match-1", "entry-1")],
  ["seasons.resetMatchResult", () => seasons.resetMatchResult("season-1", "match-1")],
  ["seasons.cancelMatch", () => seasons.cancelMatch("season-1", "match-1")],
  ["seasons.loadSeasonStandings", () => seasons.loadSeasonStandings("season-1")],
  ["seasons.loadWeeklySeasonStandings", () => seasons.loadWeeklySeasonStandings("season-1", 1)],
  ["seasons.loadPlayoffBracket", () => seasons.loadPlayoffBracket("season-1")],
  ["seasons.loadPlayoffBracketById", () => seasons.loadPlayoffBracketById("season-1", "playoff-1")],
  [
    "seasons.loadRegularSeasonSnapshotForPlayoff",
    () => seasons.loadRegularSeasonSnapshotForPlayoff("season-1", "playoff-1")
  ],
  ["seasons.generatePlayoffBracket", () => seasons.generatePlayoffBracket("season-1")],
  ["seasons.adjustDraftPlayoffSeeds", () => seasons.adjustDraftPlayoffSeeds("season-1", ["user-1"])],
  ["seasons.publishPlayoffBracket", () => seasons.publishPlayoffBracket("season-1")],
  ["seasons.finalizePlayoffBracket", () => seasons.finalizePlayoffBracket("season-1")],
  ["seasons.reopenPlayoffBracket", () => seasons.reopenPlayoffBracket("season-1")],
  ["seasons.loadSeasonParticipants", () => seasons.loadSeasonParticipants("season-1")],
  ["seasons.searchSeasonInviteCandidates", () => seasons.searchSeasonInviteCandidates("season-1", {})],
  ["seasons.sendSeasonInvite", () => seasons.sendSeasonInvite("season-1", "user-2")],
  ["seasons.cancelSeasonInvite", () => seasons.cancelSeasonInvite("season-1", "invite-1")],
  ["seasons.lookupSeasonInvite", () => seasons.lookupSeasonInvite("token")],
  ["seasons.acceptSeasonInvite", () => seasons.acceptSeasonInvite("token")],
  ["seasons.acceptSeasonInviteById", () => seasons.acceptSeasonInviteById("invite-1")],
  ["seasons.declineSeasonInvite", () => seasons.declineSeasonInvite("token")],
  ["seasons.declineSeasonInviteById", () => seasons.declineSeasonInviteById("invite-1")],
  ["seasons.listNotifications", () => seasons.listNotifications()],
  ["seasons.markNotificationRead", () => seasons.markNotificationRead("notification-1")],
  ["seasons.archiveNotification", () => seasons.archiveNotification("notification-1")],
  ["vault.loadCardPool", () => vault.loadCardPool({ ownerUserId: "user-1", seasonId: "season-1" })],
  ["vault.loadCompleteCardPool", () => vault.loadCompleteCardPool("season-1", "user-1")],
  ["vault.loadCardPoolBreakdown", () => vault.loadCardPoolBreakdown("season-1", 1)],
  [
    "vault.updateCardPoolEntry",
    () =>
      vault.updateCardPoolEntry({
        cardPrintingId: "card-1",
        expectedQuantity: 0,
        finish: "nonfoil",
        ownerUserId: "user-1",
        seasonId: "season-1",
        quantity: 1
      })
  ],
  [
    "vault.recordCommissionerWeeklyAdjustment",
    () =>
      vault.recordCommissionerWeeklyAdjustment({
        cardPrintingId: "card-1",
        finish: "nonfoil",
        ownerUserId: "user-1",
        quantityDelta: 1,
        seasonId: "season-1",
        weekNumber: 1
      })
  ],
  ["vault.loadWeeklyAddReopenings", () => vault.loadWeeklyAddReopenings("season-1", "user-1")],
  [
    "vault.reopenWeeklyAddWeek",
    () => vault.reopenWeeklyAddWeek({ ownerUserId: "user-1", seasonId: "season-1", weekNumber: 1 })
  ],
  [
    "vault.closeWeeklyAddWeek",
    () => vault.closeWeeklyAddWeek({ ownerUserId: "user-1", seasonId: "season-1", weekNumber: 1 })
  ],
  [
    "vault.changeCardPoolFinish",
    () =>
      vault.changeCardPoolFinish({
        cardPrintingId: "card-1",
        fromFinish: "nonfoil",
        quantity: 1,
        seasonId: "season-1",
        toFinish: "foil"
      })
  ],
  ["vault.loadWeeklySubmission", () => vault.loadWeeklySubmission({ seasonId: "season-1", weekNumber: 1 })],
  [
    "vault.upsertWeeklySubmission",
    () => vault.upsertWeeklySubmission({ items: [], seasonId: "season-1", version: "v1", weekNumber: 1 })
  ]
];

const NO_FIELDS = "an answer without any of its fields";
const malformedAnswers: [description: string, body: unknown][] = [
  [NO_FIELDS, {}],
  ["a list for an answer", []],
  ["a number for an answer", 7]
];

// These still read a missing list or field as empty ([], null or ""), the bug #937 fixes.
const readsMissingAsEmpty = new Set([
  "decks.checkProfileDeckOwnership",
  "decks.checkSeasonDeckOwnership",
  "decks.loadProfileDeckCardUsage",
  "decks.loadProfileDecks",
  "decks.loadSeasonCardUsage",
  "decks.loadSeasonDecks",
  "decks.reorderProfileDecks",
  "decks.reorderSeasonDecks",
  "profile.loadProfileSeasonDecks",
  "seasons.listSeasonRulesCopySources",
  "seasons.listSeasonRulesVersions",
  "seasons.loadCurrentSeasonRulesText",
  "seasons.loadSeasonStandings",
  "seasons.loadWeeklySeasonStandings",
  "seasons.lookupSeasonInvite",
  "seasons.saveSeasonRules",
  "vault.loadCardPoolBreakdown"
]);

for (const [name, read] of readers) {
  describe(name, () => {
    for (const [description, body] of malformedAnswers) {
      const failsToday = description === NO_FIELDS && readsMissingAsEmpty.has(name);
      const test = failsToday ? it.fails : it;

      test(`refuses ${description}${failsToday ? " (fails until #937)" : ""}`, async () => {
        answer(body);

        await expect(read()).rejects.toThrow();
        // So the refusal came from reading the answer, not from building the request.
        expect(globalThis.fetch).toHaveBeenCalled();
      });
    }
  });
}

// Field by field: each answer is built from the backend's own response schema (the checked-in
// OpenAPI file, kept current by CI), so "required" means what the backend promises to send.
interface Schema {
  $ref?: string;
  type?: string;
  enum?: unknown[];
  const?: unknown;
  format?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
}
interface Operation {
  responses: Record<string, { content?: Record<string, { schema: Schema }> }>;
}
// From frontend/, where the tests run, as `npm run api:check` reads it.
const openapi = JSON.parse(readFileSync("../backend/openapi.json", "utf-8")) as {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
};

function resolved(schema: Schema): Schema {
  if (schema.$ref) {
    return resolved(openapi.components.schemas[schema.$ref.split("/").pop() ?? ""]);
  }
  const options = (schema.anyOf ?? schema.oneOf ?? []).filter((option) => option.type !== "null");
  if (options.length > 0) {
    return resolved(options[0]);
  }
  if (schema.allOf?.length === 1) {
    return resolved(schema.allOf[0]);
  }
  return schema;
}

function refName(schema: Schema): string | undefined {
  const option = (schema.anyOf ?? schema.oneOf ?? []).find((candidate) => candidate.$ref);
  return (schema.$ref ?? option?.$ref)?.split("/").pop();
}

// Strings the backend's code limits to a few values while its schema says only "string".
const valuesTheSchemaLeavesOpen: Record<string, string> = {
  "AdminAuditLogResponse.outcome": "succeeded",
  "ProfileCurrentSeasonResponse.state": "current"
};

// One full answer: every property, never null, one item in each list, booleans false (so no
// "has more" loops on).
function example(schema: Schema, depth = 0): unknown {
  const shape = resolved(schema);
  if (depth > 12) {
    return null;
  }
  if (shape.const !== undefined) {
    return shape.const;
  }
  if (shape.enum) {
    return shape.enum[0];
  }
  switch (shape.type) {
    case "object":
      return Object.fromEntries(
        Object.entries(shape.properties ?? {}).map(([field, value]) => [
          field,
          valuesTheSchemaLeavesOpen[`${refName(schema)}.${field}`] ?? example(value, depth + 1)
        ])
      );
    case "array":
      return shape.items ? [example(shape.items, depth + 1)] : [];
    case "integer":
    case "number":
      return 1;
    case "boolean":
      return false;
    case "string":
      return (
        {
          uuid: "00000000-0000-4000-8000-000000000001",
          "date-time": "2026-12-31T12:00:00Z",
          date: "2026-12-31",
          uri: "https://example.invalid/card.jpg",
          email: "player@example.invalid"
        }[shape.format ?? ""] ?? "text"
      );
    default:
      return null;
  }
}

function wrongType(schema: Schema): unknown {
  switch (resolved(schema).type) {
    case "array":
      return "not a list";
    case "object":
    case "string":
      return 7;
    case "integer":
    case "number":
      return "7";
    case "boolean":
      return "true";
    default:
      return undefined;
  }
}

interface Answered {
  key: string;
  schema: Schema;
  status: number;
}

// The operation a request goes to; a fixed path segment wins over a path parameter.
function answeredBy(url: string, method: string): Answered {
  const path = url.split("?")[0];
  const [template] = Object.keys(openapi.paths)
    .filter(
      (candidate) =>
        openapi.paths[candidate][method.toLowerCase()] !== undefined &&
        new RegExp(`^${candidate.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(path)
    )
    .sort((one, two) => one.split("{").length - two.split("{").length);
  const operation = openapi.paths[template]?.[method.toLowerCase()];
  const [status, response] = Object.entries(operation?.responses ?? {}).find(([code]) =>
    code.startsWith("2")
  ) ?? ["", undefined];
  const schema = response?.content?.["application/json"]?.schema;
  if (!schema) {
    throw new Error(`No JSON answer in the OpenAPI file for ${method} ${path}.`);
  }
  return { key: `${method} ${template}`, schema, status: Number(status) };
}

type Change = (body: Record<string, unknown>) => void;

// Answers each request from its schema; `change` alters the answers of the first request's operation.
function answerFromSchema(change?: Change): { first: () => Answered | undefined } {
  let first: Answered | undefined;
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const answered = answeredBy(String(input), init?.method ?? "GET");
    first ??= answered;
    const body = example(answered.schema) as Record<string, unknown>;
    if (change && answered.key === first.key) {
      change(body);
    }
    return new Response(JSON.stringify(body), {
      status: answered.status,
      headers: { "Content-Type": "application/json" }
    });
  }) as unknown as typeof fetch;
  return { first: () => first };
}

// No full answer can be built from the schema for these; the handwritten answers below cover them.
const notInTheSchema = new Set([
  // The sandbox's routes are mounted only in a sandbox, so the OpenAPI file leaves them out.
  "sandbox.completeSandboxWeek",
  "sandbox.loadSandboxStatus",
  "sandbox.updateSandboxClock",
  // Its snapshot is a free-form object there.
  "seasons.loadRegularSeasonSnapshotForPlayoff"
]);
const schemaReaders = readers.filter(([name]) => !notInTheSchema.has(name));

// Which answer shape each reader reads first, found while the tests are collected. The first
// reader of a shape stands for the others in the field-by-field cases.
const shapes = new Map<string, { reader: string; read: () => Promise<unknown>; schema: Schema }>();
for (const [name, read] of schemaReaders) {
  const answered = answerFromSchema();
  await read().catch(() => undefined);
  const first = answered.first();
  const shape = first?.schema.$ref?.split("/").pop() ?? first?.key;
  if (first && shape && !shapes.has(shape) && resolved(first.schema).type === "object") {
    shapes.set(shape, { reader: name, read, schema: resolved(first.schema) });
  }
}
globalThis.fetch = originalFetch;

describe("every reader reads a full answer built from the backend's schema", () => {
  it.each(schemaReaders)("%s", async (_name, read) => {
    answerFromSchema();

    await read();
    expect(globalThis.fetch).toHaveBeenCalled();
  });
});

// Removing these required fields, or giving them the wrong type, still resolves: the reader
// reads them as empty (a list as [] is #937's bug) or doesn't read them at all.
const resolvesToday: Record<string, string[]> = {
  AdminHealthResponse: ["latest_sync_finished_at", "latest_sync_status"],
  AdminScryfallSyncStatusResponse: ["is_running"],
  CardPoolBreakdownEnvelope: ["players"],
  CardSearchResponse: ["items"],
  CommissionerDashboardResponse: ["current_week_label", "members", "seasons_needing_action"],
  DeckOwnershipCheckResponse: ["groups", "has_copy_limit_warnings", "has_ownership_warnings"],
  GlobalCardSearchResponse: ["items"],
  MatchResultReadEnvelope: ["player_one", "player_two"],
  NotificationsResponse: ["items"],
  ProfileDeckCardUsageEnvelope: ["decks"],
  ProfileDeckListEnvelope: ["decks"],
  ProfileSeasonDecksEnvelope: ["decks"],
  SeasonCardUsageEnvelope: ["decks", "record"],
  SeasonDeckListEnvelope: ["decks"],
  SeasonDraftListResponse: ["items"],
  SeasonInviteCandidateSearchResponse: ["items"],
  SeasonInviteLookupEnvelope: ["invite"],
  SeasonListResponse: ["items"],
  SeasonParticipantsResponse: ["items", "pending_invites"],
  SeasonRulesCopySourcesResponse: ["items"],
  // rules_version (#969) is read like settings_version, which the season detail's readers share.
  SeasonRulesResponse: ["rules_text", "rules_updated_at", "rules_updated_by_name", "rules_version"],
  SeasonRulesVersionDetailResponse: ["created_at", "created_by_name", "id"],
  SeasonRulesVersionsResponse: ["items"],
  SetSearchResponse: ["items"],
  StandingsResponse: ["standings"],
  WeeklyIntakeEnvelope: ["intake"],
  WeeklySubmissionSaveEnvelope: ["deck_changes"]
};

for (const [shape, { reader, read, schema }] of shapes) {
  describe(`${shape} (read by ${reader})`, () => {
    for (const field of schema.required ?? []) {
      const property = schema.properties?.[field] ?? {};
      const changes: [kind: string, change: Change][] = [
        ["removed", (body) => delete body[field]],
        ["wrong type", (body) => (body[field] = wrongType(property))]
      ];
      for (const [kind, change] of changes) {
        if (kind === "wrong type" && wrongType(property) === undefined) {
          continue;
        }
        const failsToday = resolvesToday[shape]?.includes(field);
        const failsUntil = resolved(property).type === "array" ? "#937" : "#977";
        const test = failsToday ? it.fails : it;

        test(`refuses ${field} ${kind}${failsToday ? ` (fails until ${failsUntil})` : ""}`, async () => {
          answerFromSchema(change);

          await expect(read()).rejects.toThrow();
        });
      }
    }
  });
}

// The shapes the schema can't give a full answer for, written by hand with the answers
// sandbox.test.ts and seasons.test.ts use. "Required" is what the backend always sends:
// backend/app/modules/sandbox/schemas.py (fields with no default), and for the snapshot the
// keys seasons/snapshots.py always writes that RegularSeasonSnapshot reads.
interface HandwrittenShape {
  shape: string;
  reader: string;
  read: () => Promise<unknown>;
  answer: () => Record<string, unknown>;
  // Each required field and its type; "a.b" is field b of the object at a.
  required: Record<string, string>;
}

function completedWeek(): Record<string, unknown> {
  return {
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
  };
}

const handwrittenShapes: HandwrittenShape[] = [
  {
    shape: "SandboxStatusResponse",
    reader: "sandbox.loadSandboxStatus",
    read: () => sandbox.loadSandboxStatus(),
    answer: () => ({ enabled: true, current_user_id: "user-1" }),
    required: { enabled: "boolean", current_user_id: "string" }
  },
  {
    shape: "SandboxClockResponse",
    reader: "sandbox.updateSandboxClock",
    read: () => sandbox.updateSandboxClock({ reset: true }),
    answer: () => ({
      now: "2026-06-04T12:00:00Z",
      real_now: "2026-06-03T12:00:00Z",
      offset_seconds: 86_400,
      business_today: "2026-06-04"
    }),
    required: { now: "string", real_now: "string", offset_seconds: "integer", business_today: "string" }
  },
  {
    shape: "SandboxCompleteWeekResponse",
    reader: "sandbox.completeSandboxWeek",
    read: () => sandbox.completeSandboxWeek("season-1", true),
    answer: () => completedWeek(),
    required: {
      phase: "string",
      week_completed: "integer",
      sandbox_date: "string",
      clock_advanced: "boolean",
      playoffs_finalized: "boolean",
      players: "array",
      open_matches: "array"
    }
  },
  {
    shape: "RegularSeasonSnapshotEnvelope",
    reader: "seasons.loadRegularSeasonSnapshotForPlayoff",
    read: () => seasons.loadRegularSeasonSnapshotForPlayoff("season-1", "playoff-1"),
    answer: () => ({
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
        ],
        participants: [
          {
            user_id: "user-1",
            username: "commish",
            display_name: "Commissioner",
            role: "commissioner",
            status: "active",
            joined_at: "2026-05-25T12:00:00Z"
          },
          {
            user_id: "user-2",
            username: "member",
            display_name: null,
            role: "member",
            status: "active",
            joined_at: "2026-05-25T12:00:00Z"
          }
        ]
      },
      captured_at: "2026-09-05T12:05:00Z"
    }),
    required: {
      regular_season_snapshot: "object",
      captured_at: "string",
      "regular_season_snapshot.season": "object",
      "regular_season_snapshot.standings": "array",
      "regular_season_snapshot.leaderboard": "array",
      "regular_season_snapshot.matches": "array",
      "regular_season_snapshot.participants": "array"
    }
  }
];

// Removing these required fields, or giving them the wrong type, still resolves: a list is read
// as [] (#937's bug), a flag as false, a week as null.
const handwrittenResolvesToday: Record<string, string[]> = {
  SandboxStatusResponse: ["enabled"],
  SandboxCompleteWeekResponse: [
    "week_completed",
    "clock_advanced",
    "playoffs_finalized",
    "players",
    "open_matches"
  ],
  RegularSeasonSnapshotEnvelope: [
    "regular_season_snapshot.standings",
    "regular_season_snapshot.leaderboard",
    "regular_season_snapshot.matches",
    "regular_season_snapshot.participants"
  ]
};

for (const { shape, reader, read, answer: build, required } of handwrittenShapes) {
  describe(`${shape} (read by ${reader}, answer written by hand)`, () => {
    it("reads the full answer", async () => {
      answer(build());

      await read();
      expect(globalThis.fetch).toHaveBeenCalled();
    });

    for (const [path, type] of Object.entries(required)) {
      const [outer, inner] = path.split(".");
      const holder = (body: Record<string, unknown>) =>
        (inner ? body[outer] : body) as Record<string, unknown>;
      const field = inner ?? outer;
      const changes: [kind: string, change: Change][] = [
        ["removed", (body) => delete holder(body)[field]],
        ["wrong type", (body) => (holder(body)[field] = wrongType({ type }))]
      ];
      for (const [kind, change] of changes) {
        const failsToday = handwrittenResolvesToday[shape]?.includes(path);
        const failsUntil = type === "array" ? "#937" : "#977";
        const test = failsToday ? it.fails : it;

        test(`refuses ${path} ${kind}${failsToday ? ` (fails until ${failsUntil})` : ""}`, async () => {
          const body = build();
          change(body);
          answer(body);

          await expect(read()).rejects.toThrow();
        });
      }
    }
  });
}

describe("SandboxCompleteWeekResponse (read by sandbox.completeSandboxWeek, answer written by hand)", () => {
  // week_completed is required but nullable: a playoff week has none, so refusing a missing week
  // (#977) must still read an explicit null.
  it("reads a playoff summary whose week_completed is null", async () => {
    answer({ ...completedWeek(), phase: "playoffs", week_completed: null });

    await expect(sandbox.completeSandboxWeek("season-1", true)).resolves.toMatchObject({
      phase: "playoffs",
      weekCompleted: null
    });
  });
});

describe("auth.loadCurrentUser", () => {
  // It never throws: a session check that can't be read is an error state, not a signed-out one.
  it.each(malformedAnswers)("answers %s with a session error", async (_description, body) => {
    answer(body);

    await expect(auth.loadCurrentUser()).resolves.toMatchObject({ status: "error" });
  });
});
