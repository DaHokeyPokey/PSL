import { useEffect, useRef, type ReactNode } from "react";

import type { ProfileDeckSummary } from "../api/decks";

// One named window per kind (#475), so opening another pool or deck reuses that window instead of piling up windows.
// Cards open in the in-page pop-up, never a window (#523).
const VIEWER_WINDOW_SIZES = {
  deck: [1200, 850],
  import: [900, 850],
  pool: [1200, 850],
  rules: [760, 850],
  "weekly-add": [1200, 900]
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
  // An Import window asks the page that opened it whether its Vault has unsaved changes; the page answers.
  | { type: "vault-draft-query"; pageId: string }
  | { type: "vault-draft"; pageId: string; dirty: boolean }
  // An Import window asks the page that opened it to open one of that page's decks. A season deck carries
  // its season, since a page can show profile and season modules side by side (#471).
  | { type: "open-deck"; pageId: string; deckId: string; seasonId?: string }
  | { type: "rules-version-restore"; pageId: string; seasonId: string; rulesText: string };

const CHANNEL_NAME = "psl";

// Shown after a save whose announcement could not go out: the save stands, only other windows miss it.
export const ANNOUNCEMENT_LOST_NOTE = "Other open PSL windows may not show this change until you reload them.";
// Starts the message a window shows, staying open, when a command for the page that opened it cannot go out.
export const OPENER_UNREACHABLE = "Couldn't reach the PSL page that opened this window.";

// Tells every other open PSL page and window, never this one, that something changed. Never throws: false means
// the message could not go out (no BroadcastChannel and storage refused it, full or denied).
export function announce(message: PslAnnouncement): boolean {
  const sent = { ...message, from: PAGE_ID };
  try {
    if (typeof BroadcastChannel === "function") {
      const channel = new BroadcastChannel(CHANNEL_NAME);
      channel.postMessage(sent);
      channel.close();
      return true;
    }
    // Without BroadcastChannel, setting the key fires the storage event in the other pages; removing it stores nothing.
    localStorage.setItem(CHANNEL_NAME, JSON.stringify(sent));
    localStorage.removeItem(CHANNEL_NAME);
    return true;
  } catch {
    return false;
  }
}

// Calls onAnnouncement with what other PSL pages and windows announce.
export function useAnnouncements(onAnnouncement: (message: PslAnnouncement) => void) {
  const handlerRef = useRef(onAnnouncement);
  useEffect(() => {
    handlerRef.current = onAnnouncement;
  });

  useEffect(() => {
    function receive(data: unknown) {
      const message = data as (PslAnnouncement & { from?: string }) | null;
      if (message?.type && message.from !== PAGE_ID) {
        handlerRef.current(message);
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
  }, []);
}

// A viewer's own window: a slim PSL header with the window's title and an Open PSL link, then only the viewer.
export function ViewerWindowFrame({
  children,
  isLoading = false,
  loadError = null,
  title
}: {
  children?: ReactNode;
  isLoading?: boolean;
  loadError?: string | null;
  title: string;
}) {
  useEffect(() => {
    document.title = `${title} · PSL`;
  }, [title]);

  return (
    <section className="psl-viewer-window">
      <header className="psl-viewer-window-header">
        <img alt="" className="psl-viewer-window-symbol" height="32" src="/psl-symbol.png" width="32" />
        <h1 className="title is-5">{title}</h1>
        {/* A new tab: following the link here would turn this window into a full PSL page. */}
        <a className="button is-small is-light" href="/home" rel="noreferrer" target="_blank">
          Open PSL
        </a>
      </header>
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
