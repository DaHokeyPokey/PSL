/// <reference types="vitest/jsdom" />

// Node 25+ defines its own localStorage global (unusable without --localstorage-file), so Vitest skips jsdom's.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: jsdom.window.localStorage
});
