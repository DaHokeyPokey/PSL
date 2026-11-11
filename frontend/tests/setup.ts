/// <reference types="vitest/jsdom" />

// Node 25+ has its own localStorage global (undefined without --localstorage-file) that hides jsdom's.
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: jsdom.window.localStorage
});
