import { isValidSandboxOffsetSeconds, loadSandboxStatus } from "../api/sandbox";

// The one place allowed to read the browser clock (see eslint.config.js); everything else calls appNow().
export const SANDBOX_OFFSET_STORAGE_KEY = "psl.sandbox.clockOffsetSeconds";

export function appNow(): number {
  return Date.now() + readStoredOffsetSeconds() * 1000;
}

export function appDate(): Date {
  return new Date(appNow());
}

// Called once per sign-in. Errors other than the sandbox-off 404 leave the stored offset alone, and an
// answer that arrives once isCurrent() is false (the user signed out or in again) changes nothing.
export async function syncSandboxClock(isCurrent: () => boolean = () => true): Promise<void> {
  const status = await loadSandboxStatus().catch(() => undefined);
  if (status === undefined || !isCurrent()) {
    return;
  }
  if (status === null) {
    writeStoredOffset(null);
    return;
  }
  const offsetSeconds = status.clock?.offsetSeconds ?? 0;
  // Reload only when the new offset was really stored, so blocked storage cannot loop.
  if (offsetSeconds !== readStoredOffsetSeconds() && writeStoredOffset(String(offsetSeconds))) {
    window.location.reload();
  }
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
