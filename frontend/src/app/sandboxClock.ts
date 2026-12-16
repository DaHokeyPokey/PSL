import { isValidSandboxOffsetSeconds, loadSandboxStatus, type SandboxStatus } from "../api/sandbox";

// The one place allowed to read the browser clock (see eslint.config.js); everything else calls appNow().
export const SANDBOX_OFFSET_STORAGE_KEY = "psl.sandbox.clockOffsetSeconds";
// The bar's last open (without a week's summary) and collapsed heights, kept while the last answer says the sandbox
// is on: the next page load holds the one for how the bar was left (#687).
export const SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY = "psl.sandbox.toolbarHeight";
export const SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY = "psl.sandbox.toolbarCollapsedHeight";

export function appNow(): number {
  return Date.now() + readStoredOffsetSeconds() * 1000;
}

export function appDate(): Date {
  return new Date(appNow());
}

// Today's league date as YYYY-MM-DD, the day the server uses for weeks and match days.
export function todayDateString(): string {
  const [month, day, year] = new Intl.DateTimeFormat("en-US", {
    day: "2-digit",
    month: "2-digit",
    // shortcut: the server accepts only America/New_York, read season.businessTimezone if that changes.
    timeZone: "America/New_York",
    year: "numeric"
  })
    .format(appDate())
    .split("/");
  return `${year}-${month}-${day}`;
}

// Called once per sign-in. Errors other than the sandbox-off 404 leave the stored offset alone, and an
// answer that arrives once isCurrent() is false (the user signed out or in again) changes nothing.
// Resolves to the status while the sandbox is on, else null, so the toolbar needs no second request.
export async function syncSandboxClock(isCurrent: () => boolean = () => true): Promise<SandboxStatus | null> {
  const status = await loadSandboxStatus().catch(() => undefined);
  if (status === undefined || !isCurrent()) {
    return null;
  }
  if (status === null) {
    writeStoredOffset(null);
    try {
      window.localStorage.removeItem(SANDBOX_TOOLBAR_HEIGHT_STORAGE_KEY);
      window.localStorage.removeItem(SANDBOX_TOOLBAR_COLLAPSED_HEIGHT_STORAGE_KEY);
    } catch {
      // Blocked storage keeps nothing to forget.
    }
    return null;
  }
  const offsetSeconds = status.clock?.offsetSeconds ?? 0;
  // Reload only when the new offset was really stored, so blocked storage cannot loop.
  if (offsetSeconds !== readStoredOffsetSeconds() && writeStoredOffset(String(offsetSeconds))) {
    window.location.reload();
  }
  return status;
}

// After a clock change: storing the new offset first leaves the sign-in sync nothing to reload for.
export function reloadWithSandboxOffset(offsetSeconds: number): void {
  writeStoredOffset(String(offsetSeconds));
  window.location.reload();
}

// Kept in storage so the first render after a reload already uses the sandbox date.
function readStoredOffsetSeconds(): number {
  try {
    const offsetSeconds = Number(window.localStorage.getItem(SANDBOX_OFFSET_STORAGE_KEY));
    return isValidSandboxOffsetSeconds(offsetSeconds) ? offsetSeconds : 0;
  } catch {
    return 0;
  }
}

function writeStoredOffset(value: string | null): boolean {
  try {
    if (value === null) {
      window.localStorage.removeItem(SANDBOX_OFFSET_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SANDBOX_OFFSET_STORAGE_KEY, value);
    }
    return true;
  } catch {
    return false;
  }
}
