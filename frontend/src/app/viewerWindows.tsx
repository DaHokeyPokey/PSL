import { useEffect, useRef, type ReactNode } from "react";
import { matchPath } from "react-router-dom";

import type { ProfileDeckSummary } from "../api/decks";

// One named window per kind (#475), so opening another pool or deck reuses that window instead of piling up windows.
// Cards open in the in-page pop-up, never a window (#523).
const VIEWER_WINDOW_SIZES = {
  deck: [1200, 850],
  // As wide as its mockup (#794).
  import: [1100, 850],
  pool: [1200, 850],
  rules: [760, 850],
  // A saved rules version waiting on its Restore keeps a window apart from the season rules (#755).
  "rules-version": [760, 850],
  // As wide as its mockup, so its header stays one row (#702).
  "weekly-add": [1440, 900]
} as const;

export type ViewerWindowKind = keyof typeof VIEWER_WINDOW_SIZES;
// "blocked": the browser refused the window. "narrow": under 768 px a window would only be another tab.
// Both keep today's in-page pop-up.
export type ViewerWindowOutcome = "window" | "blocked" | "narrow";

export function openViewerWindow(kind: ViewerWindowKind, path: string): ViewerWindowOutcome {
  if (window.innerWidth < 768) {
    return "narrow";
  }
  const [width, height] = VIEWER_WINDOW_SIZES[kind];
  const opened = window.open(path, `psl-${kind}`, `popup,width=${width},height=${height}`);
  if (!opened) {
    return "blocked";
  }
  opened.focus();
  return "window";
}

// Shown in the in-page pop-up that stands in for a blocked window.
export function WindowBlockedNote() {
  return (
    <p className="notification is-warning is-light psl-window-blocked-note">
      Your browser blocked the window, so it&apos;s shown here.
    </p>
  );
}

// This page's id, so a window can answer only the page that opened it. Not a secret: any id works.
export const PAGE_ID = Math.random().toString(36).slice(2);

export type PslAnnouncement =
  // A Weekly Add save: the season's pool, the listed season decks and the Weekly Add allowance changed.
  | { type: "season-pool-changed"; seasonId: string; deckIds: string[] }
  // A Vault import changed the saved Vault.
  | { type: "vault-changed" }
  | { type: "profile-deck-imported"; deck: ProfileDeckSummary }
  // A deck renamed (#466), so open pages and windows show its new name. A season deck carries its season.
  | { type: "deck-renamed"; deckId: string; name: string; seasonId?: string }
  // A match's result or agreed time changed on its match page, so that match's other open pages reload it (#735).
  | { type: "match-result-changed"; seasonId: string; matchId: string }
  // An Import window asks the page that opened it whether its Vault has unsaved changes; the page answers.
  | { type: "vault-draft-query"; pageId: string }
  | { type: "vault-draft"; pageId: string; dirty: boolean }
  // The page that opened a window answers its commands and questions below with the request's id (#755).
  | OpenerRequest
  // dirty and draftId answer a rules-editor-query; refused says the page didn't take a command, so the window stays.
  // unconfirmed, with refused: Open Deck's deck loaded, but the page can't confirm it still shows (#797).
  | { type: "opener-reply"; requestId: string; dirty?: boolean; draftId?: string; refused?: boolean; unconfirmed?: boolean };

// What a window asks of the page that opened it (pageId), sent with askOpener (#755).
export type OpenerRequest =
  // An Import window asks the page that opened it to open one of that page's decks. A season deck carries
  // its season, since a page can show profile and season modules side by side (#471).
  | { type: "open-deck"; pageId: string; requestId?: string; deckId: string; seasonId?: string }
  // A restore names the editor it was confirmed against: the draftId of the page's answer to its query.
  | { type: "rules-version-restore"; pageId: string; requestId?: string; seasonId: string; rulesText: string; draftId?: string }
  // A rules version window asks whether the editor has unsaved changes; the answer carries dirty, and a draftId only
  // from an editor that can take a version.
  | { type: "rules-editor-query"; pageId: string; requestId?: string; seasonId: string }
  // After an unknown import outcome the Import window reloads the page that opened it, not itself.
  | { type: "reload-page"; pageId: string; requestId?: string };

export type OpenerReply = Extract<PslAnnouncement, { type: "opener-reply" }>;

const CHANNEL_NAME = "psl";

// Shown after a save whose announcement could not go out: the save stands, only other windows miss it.
export const ANNOUNCEMENT_LOST_NOTE = "Other open PSL windows may not show this change until you reload them.";
// Starts the message a window shows, staying open, when a command for the page that opened it cannot go out.
export const OPENER_UNREACHABLE = "Couldn't reach the PSL page that opened this window.";

// Tells every other open PSL page and window that something changed, and with alsoThisPage this page too: for a change
// whose own view went away meanwhile, so a newer one here hears it (#881). Never throws: false means the message could
// not go out (no BroadcastChannel and storage refused it, full or denied).
export function announce(message: PslAnnouncement, { alsoThisPage = false }: { alsoThisPage?: boolean } = {}): boolean {
  const sent = { ...message, from: alsoThisPage ? null : PAGE_ID };
  try {
    if (typeof BroadcastChannel === "function") {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.postMessage(sent);
      channel.close();
      return true;
    }
    // Without BroadcastChannel the page that sets the key never gets its storage event, so it gets its own copy, once,
    // before storage can refuse the key.
    const stored = JSON.stringify(sent);
    if (alsoThisPage) {
      window.dispatchEvent(new StorageEvent("storage", { key: CHANNEL_NAME, newValue: stored }));
    }
    // Setting the key fires the storage event in the other pages; removing it stores nothing.
    localStorage.setItem(CHANNEL_NAME, stored);
    localStorage.removeItem(CHANNEL_NAME);
    return true;
  } catch {
    return false;
  }
}

// Hears what other PSL pages and windows announce until the returned stop is called.
function listen(onAnnouncement: (message: PslAnnouncement) => void): () => void {
  function receive(data: unknown) {
    const message = data as (PslAnnouncement & { from?: string }) | null;
    if (message?.type && message.from !== PAGE_ID) {
      onAnnouncement(message);
    }
  }

  if (typeof BroadcastChannel === "function") {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    channel.onmessage = (event: MessageEvent) => receive(event.data);
    return () => channel.close();
  }

  function onStorage(event: StorageEvent) {
    if (event.key === CHANNEL_NAME && event.newValue) {
      receive(JSON.parse(event.newValue));
    }
  }
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

// Calls onAnnouncement with what other PSL pages and windows announce.
export function useAnnouncements(onAnnouncement: (message: PslAnnouncement) => void) {
  const handlerRef = useRef(onAnnouncement);
  useEffect(() => {
    handlerRef.current = onAnnouncement;
  });

  useEffect(() => listen((message) => handlerRef.current(message)), []);
}

// How long a window waits for the page that opened it to answer. That page answers at once if it is still there.
export const OPENER_REPLY_TIMEOUT_MS = 1500;
// Open Deck is answered only once that page has read the deck, so its wait allows for a slow deck read.
export const OPEN_DECK_REPLY_TIMEOUT_MS = 15_000;

// Sends a window's command or question to the page that opened it (#755), and resolves with that page's answer,
// or null when no page answers in time: it was closed, reloaded (a new PAGE_ID), moved away or switched season.
export function askOpener(request: OpenerRequest, timeoutMs = OPENER_REPLY_TIMEOUT_MS): Promise<OpenerReply | null> {
  const requestId = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const stop = listen((message) => {
      if (message.type === "opener-reply" && message.requestId === requestId) {
        finish(message);
      }
    });
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    function finish(reply: OpenerReply | null) {
      window.clearTimeout(timer);
      stop();
      resolve(reply);
    }
    if (!announce({ ...request, requestId })) {
      finish(null);
    }
  });
}

// The opener's answer to a window's request; a request sent without an id waits for none.
export function answerOpenerRequest(request: OpenerRequest, answer: Omit<OpenerReply, "requestId" | "type"> = {}) {
  if (request.requestId) {
    announce({ ...answer, requestId: request.requestId, type: "opener-reply" });
  }
}

// A viewer's own window (#475): any /window/ path, in any case (#684).
export function isViewerWindowPath(pathname: string): boolean {
  return matchPath({ path: "/window", end: false }, pathname) !== null;
}

// Each viewer window's route in AppRoutes.tsx, with its title.
const VIEWER_WINDOW_TITLES = [
  ["/window/seasons/:seasonId/rules", "Season rules"],
  ["/window/seasons/:seasonId/rules/versions/:versionId", "Rules version"],
  ["/window/seasons/:seasonId/pools/:userId", "Card pool"],
  ["/window/seasons/:seasonId/matches/:matchId/decks/:submissionId", "Deck"],
  ["/window/seasons/:seasonId/weekly-add", "Weekly Add"],
  ["/window/import", "Import cards"]
] as const;

// A window's title before its own content names it (#755): its guard, session and loading screens use it. Routes match
// as the router matches them, so an address no viewer has is titled "PSL" alone (#753).
export function viewerWindowTitle(pathname: string): string {
  return VIEWER_WINDOW_TITLES.find(([path]) => matchPath(path, pathname))?.[1] ?? "PSL";
}

// A viewer's own window: a slim PSL header with the window's title, then only the viewer.
export function ViewerWindowFrame({
  children,
  hasOwnHeader = false,
  isLoading = false,
  loadError = null,
  title
}: {
  children?: ReactNode;
  // The viewer has its own header row and fills the window with it, as the Weekly Add (#702) and the Import (#794) do.
  hasOwnHeader?: boolean;
  isLoading?: boolean;
  loadError?: string | null;
  title: string;
}) {
  useEffect(() => {
    // An address no viewer has is titled "PSL" alone (#753).
    document.title = title === "PSL" ? title : `${title} · PSL`;
  }, [title]);

  return (
    <section className={hasOwnHeader ? "psl-viewer-window has-own-header" : "psl-viewer-window"}>
      {hasOwnHeader ? null : (
        <header className="psl-viewer-window-header">
          <img alt="" className="psl-viewer-window-symbol" height="32" src="/psl-symbol.png" width="32" />
          <h1 className="title is-5">{title}</h1>
        </header>
      )}
      {loadError ? (
        <div className="notification is-warning is-light" role="alert">
          {loadError}
        </div>
      ) : isLoading ? (
        <p role="status">Loading…</p>
      ) : (
        children
      )}
    </section>
  );
}
