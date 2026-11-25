/// <reference types="vitest/jsdom" />

import { vi } from "vitest";

// Node 25+ defines its own localStorage global (unusable without --localstorage-file), so Vitest skips jsdom's.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: jsdom.window.localStorage
});

// App tests queue fetch responses in call order, so keep the sign-in sandbox status check out of them:
// it fails like an unreachable server and changes nothing. Sandbox tests call vi.unmock on this module.
vi.mock("../src/api/sandbox", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/sandbox")>()),
  loadSandboxStatus: vi.fn(async () => {
    throw new Error("The sandbox status check is not part of this test.");
  })
}));
