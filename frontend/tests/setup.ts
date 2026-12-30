/// <reference types="vitest/jsdom" />

import { afterEach, beforeEach, vi } from "vitest";

import { setViewerTimeZone } from "../src/app/formatTime";

// Node 25+ defines its own localStorage global (unusable without --localstorage-file), so Vitest skips jsdom's.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: jsdom.window.localStorage
});

// Testing Library puts a space between two elements' text only where one isn't display: inline, and jsdom loads no
// app.css. So this sheet gives the layout that separates words in the browser to the elements whose names need it:
// without it "Adjust Helpful Hunter" is "AdjustHelpful Hunter", and a check that no such button exists passes for
// nothing (#845). A name that joins two words the browser separates means its element belongs here. Text that is inline
// in the browser stays out. An adopted sheet stays when a test clears the page, and :where() lets a test's styles win.
const wordLayout = new CSSStyleSheet();
wordLayout.replaceSync(`
  /* Children of the flex and grid boxes in app.css. */
  :where(
    .navbar-start,
    .psl-admin-chips,
    .psl-admin-role-select,
    .psl-admin-sidebar,
    .psl-auth-actions,
    .psl-auth-alt,
    .psl-card-modal-mana-cost,
    .psl-create-season-field.psl-upcoming-checkbox-field,
    .psl-deck-box-card-content,
    .psl-deck-box-card-sub,
    .psl-deck-library-columns-menu,
    .psl-filter-option-list,
    .psl-home-band,
    .psl-home-tile,
    .psl-home-tile-heading,
    .psl-home-tiles,
    .psl-import-option,
    .psl-import-tabs,
    .psl-match-crumb,
    .psl-match-score-switch,
    .psl-match-time-option,
    .psl-match-times,
    .psl-match-winner-option,
    .psl-match-winner-pick,
    .psl-profile-notification-item,
    .psl-profile-recent-match,
    .psl-season-bracket-round,
    .psl-season-card-actions,
    .psl-season-match-result,
    .psl-season-player,
    .psl-season-vault-weekly-add,
    .psl-set-filter-children,
    .psl-upcoming-edit-grid,
    .psl-vault-confirmation-copy,
    .psl-vault-context-row
  ) > :where(:not([hidden])),
  /* Hidden text, and elements app.css or Bulma makes blocks. */
  :where(
    .is-sr-only,
    .label,
    .select,
    .textarea,
    .psl-admin-check small,
    .psl-import-sheets > label
  ),
  /* Inline in the browser too, but Testing Library trims the space its text starts with ("Instants · 2"). */
  :where(.psl-active-deck-list-count) {
    display: block;
  }
`);
document.adoptedStyleSheets = [wordLayout];

// App tests queue fetch responses in call order, so keep the sign-in sandbox status check out of them:
// it fails like an unreachable server and changes nothing. Sandbox tests call vi.unmock on this module.
vi.mock("../src/api/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/sandbox")>()),
  loadSandboxStatus: vi.fn(async () => {
    throw new Error("The sandbox status check is not part of this test.");
  })
}));

// The same for the user menu's sign-in profile load. AppShell tests call vi.unmock on this module.
vi.mock("../src/api/profile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/profile")>()),
  loadSignInProfile: vi.fn(async () => {
    throw new Error("The sign-in profile load is not part of this test.");
  })
}));

// The same for the Profile Notifications tab's count, loaded when the profile opens (#707).
vi.mock("../src/features/profile/profileUnreadBadge", () => ({
  loadProfileUnreadBadge: vi.fn(async () => "")
}));

// jsdom has no window.open. Viewers open their own windows (#475), so every test starts with the browser
// blocking them, which shows the in-page pop-up; a test that wants a window sets the return value.
beforeEach(() => {
  vi.spyOn(window, "open").mockClear().mockReturnValue(null);
});

// The signed-in user's profile timezone is module state: start every test on the browser's zone.
afterEach(() => {
  setViewerTimeZone(null);
});
