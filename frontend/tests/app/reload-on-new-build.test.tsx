import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter, RouterProvider, type To } from "react-router-dom";

import { useReloadOnNewBuild } from "../../src/app/reloadOnNewBuild";
import { holdAnswers } from "../heldAnswers";

const RUNNING_BUILD = "http://localhost:3000/assets/index-OLD111.js";
const RUNNING_ENTRY = "/assets/index-OLD111.js";
const NEW_ENTRY = "/assets/index-NEW222.js";
const ONE_MINUTE_MS = 60_000;

function indexHtml(entrySrc: string | null): string {
  const entry = entrySrc ? `<script type="module" crossorigin src="${entrySrc}"></script>` : "";
  return `<!doctype html><html><head>${entry}</head><body><div id="root"></div></body></html>`;
}

// What the server answers when the tab fetches index.html.
function serve(answer: () => Promise<Response>) {
  const fetchMock = vi.fn(answer);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function serveEntry(entrySrc: string | null) {
  return serve(() => Promise.resolve(new Response(indexHtml(entrySrc), { status: 200 })));
}

function stubLocation() {
  const assign = vi.fn();
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, assign, reload });
  return { assign, reload };
}

function blockedStorage(): never {
  throw new DOMException("Storage is blocked.", "SecurityError");
}

function BuildWatcher({ buildKey }: { buildKey: string }) {
  useReloadOnNewBuild(buildKey);
  return null;
}

// A tab running the build with this key, open on /home unless another page is given.
function openTab(buildKey = RUNNING_BUILD, openedAt = "/home") {
  const router = createMemoryRouter([{ path: "*", element: <BuildWatcher buildKey={buildKey} /> }], {
    initialEntries: [openedAt]
  });
  const view = render(<RouterProvider router={router} />);
  return {
    back: () => act(() => router.navigate(-1)),
    close: view.unmount,
    goTo: (to: To) => act(() => router.navigate(to))
  };
}

// Let a running index.html check finish.
function settle() {
  return act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
}

function showTab(visibilityState: DocumentVisibilityState) {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(visibilityState);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

describe("load a new build on the next page change", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it("full-loads the destination on the next page change once a new build is served", async () => {
    const { assign, reload } = stubLocation();
    const fetchMock = serveEntry(NEW_ENTRY);
    const tab = openTab();

    await tab.goTo("/seasons/4");
    await settle();

    expect(fetchMock).toHaveBeenCalledWith("/", { cache: "no-cache" });
    expect(assign).not.toHaveBeenCalled();

    await tab.goTo("/seasons/4?view=standings");
    expect(assign).not.toHaveBeenCalled();

    await tab.goTo("/profile?tab=decks#top");

    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(`${window.location.origin}/profile?tab=decks#top`);
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps the full load on this site when the destination pathname starts with //", async () => {
    const { assign } = stubLocation();
    serveEntry(NEW_ENTRY);
    // The SPA fallback serves any path, so a link can open the app on a pathname that starts with //.
    const tab = openTab(RUNNING_BUILD, "//attacker.example/path?q=1#h");

    await tab.goTo("/home");
    await settle();
    await tab.back();

    expect(assign).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith(`${window.location.origin}//attacker.example/path?q=1#h`);
  });

  it("does not count a hash-only change as a page change", async () => {
    const { assign } = stubLocation();
    const fetchMock = serveEntry(NEW_ENTRY);
    const tab = openTab();

    await tab.goTo("/home#top");
    await settle();

    expect(fetchMock).not.toHaveBeenCalled();

    showTab("visible");
    await settle();
    await tab.goTo("/home#bottom");

    expect(assign).not.toHaveBeenCalled();

    await tab.goTo("/profile");

    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("keeps page changes in-app while the same build is served", async () => {
    const { assign } = stubLocation();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const fetchMock = serveEntry(RUNNING_ENTRY);
    const tab = openTab();

    await tab.goTo("/seasons/4");
    await settle();
    now.mockReturnValue(1_000_000 + ONE_MINUTE_MS);
    await tab.goTo("/profile");
    await settle();
    await tab.goTo("/vault");

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(assign).not.toHaveBeenCalled();
  });

  it("fetches index.html at most once a minute across page changes", async () => {
    stubLocation();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const fetchMock = serveEntry(RUNNING_ENTRY);
    const tab = openTab();

    await tab.goTo("/seasons/4");
    await settle();
    now.mockReturnValue(1_000_000 + ONE_MINUTE_MS - 1);
    await tab.goTo("/profile");
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000 + ONE_MINUTE_MS);
    await tab.goTo("/vault");
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["the tab is offline", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["the server answers 503", () => Promise.resolve(new Response(indexHtml(NEW_ENTRY), { status: 503 }))],
    ["index.html has no entry script", () => Promise.resolve(new Response(indexHtml(null), { status: 200 }))]
  ])("leaves navigation as today when %s", async (_case, answer) => {
    const { assign } = stubLocation();
    const fetchMock = serve(answer);
    const tab = openTab();

    await tab.goTo("/seasons/4");
    await settle();
    await tab.goTo("/profile");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
  });

  it("does not full-load again when the full load lands on a build that still looks old", async () => {
    const { assign } = stubLocation();
    serveEntry(NEW_ENTRY);
    const firstTab = openTab();
    await firstTab.goTo("/seasons/4");
    await settle();
    await firstTab.goTo("/profile");
    firstTab.close();

    // The full load came back on the same build, and index.html still names another one.
    const reloadedTab = openTab();
    await reloadedTab.goTo("/seasons/4");
    await settle();
    await reloadedTab.goTo("/vault");

    expect(assign).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<Storage>]>([
    ["reading it throws", { getItem: blockedStorage }],
    ["writing it throws", { getItem: () => null, setItem: blockedStorage }]
  ])("never full-loads without sessionStorage: %s", async (_case, storage) => {
    const { assign } = stubLocation();
    serveEntry(NEW_ENTRY);
    vi.stubGlobal("sessionStorage", storage);
    const tab = openTab();

    await tab.goTo("/seasons/4");
    await settle();
    await tab.goTo("/profile");

    expect(assign).not.toHaveBeenCalled();
  });

  it("does not check without a hashed entry, as on the dev server", async () => {
    stubLocation();
    const fetchMock = serveEntry(NEW_ENTRY);
    const tab = openTab("http://localhost:5173/src/main.tsx");

    await tab.goTo("/seasons/4");
    showTab("visible");
    await settle();

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("checks when the tab is shown again and full-loads on the next page change", async () => {
    const { assign, reload } = stubLocation();
    const fetchMock = serveEntry(NEW_ENTRY);
    const tab = openTab();

    showTab("hidden");
    expect(fetchMock).not.toHaveBeenCalled();

    showTab("visible");
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();

    await tab.goTo("/seasons/4");

    expect(assign).toHaveBeenCalledWith(`${window.location.origin}/seasons/4`);
    expect(reload).not.toHaveBeenCalled();
  });

  it("still full-loads on the next page change when an older check that saw the old build answers last (#951)", async () => {
    const { assign, reload } = stubLocation();
    serveEntry(RUNNING_ENTRY);
    const tab = openTab();
    const checks = holdAnswers((url) => url === "/");

    showTab("visible");
    showTab("visible");
    expect(checks).toHaveLength(2);
    const [older, newer] = checks;
    await newer.land(new Response(indexHtml(NEW_ENTRY), { status: 200 }));
    await older.land(new Response(indexHtml(RUNNING_ENTRY), { status: 200 }));
    await tab.goTo("/seasons/4");

    expect(assign).toHaveBeenCalledWith(`${window.location.origin}/seasons/4`);
    expect(reload).not.toHaveBeenCalled();
  });

  it("checks when the tab is shown again even within a minute of a page-change check", async () => {
    stubLocation();
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const fetchMock = serveEntry(RUNNING_ENTRY);
    const tab = openTab();

    await tab.goTo("/seasons/4");
    await settle();
    now.mockReturnValue(1_000_000 + 1_000);
    showTab("visible");
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
