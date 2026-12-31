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
  ["seasons.saveSeasonRules", () => seasons.saveSeasonRules("season-1", "Be kind.")],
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

describe("auth.loadCurrentUser", () => {
  // It never throws: a session check that can't be read is an error state, not a signed-out one.
  it.each(malformedAnswers)("answers %s with a session error", async (_description, body) => {
    answer(body);

    await expect(auth.loadCurrentUser()).resolves.toMatchObject({ status: "error" });
  });
});
