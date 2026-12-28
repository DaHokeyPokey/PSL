/// <reference types="vitest/jsdom" />

import { afterEach, beforeEach, vi } from "vitest";

import { setViewerTimeZone } from "../src/app/formatTime";

// Node 25+ defines its own localStorage global (unusable without --localstorage-file), so Vitest skips jsdom's.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: jsdom.window.localStorage
});

// Testing Library puts a space between two elements' text only where one isn't display: inline. jsdom loads no app.css,
// so it calls flex children and screen-reader-only text inline, and names lose spaces the browser has: "Adjust Helpful
// Hunter" became "AdjustHelpful Hunter", which also lets a check that no such button exists pass for nothing (#845).
// shortcut: text with no space in the browser either (a<b>b</b>) gets one here too, check such a name in a browser test.
const jsdomComputedStyle = window.getComputedStyle;
window.getComputedStyle = (element, pseudoElement) => {
  const style = jsdomComputedStyle(element, pseudoElement);
  style.getPropertyValue = (property) => {
    const value = CSSStyleDeclaration.prototype.getPropertyValue.call(style, property);
    return property === "display" && value === "inline" ? "inline-block" : value;
  };
  return style;
};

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

// jsdom has no window.open. Viewers open their own windows (#475), so every test starts with the browser
// blocking them, which shows the in-page pop-up; a test that wants a window sets the return value.
beforeEach(() => {
  vi.spyOn(window, "open").mockClear().mockReturnValue(null);
});

// The signed-in user's profile timezone is module state: start every test on the browser's zone.
afterEach(() => {
  setViewerTimeZone(null);
});
