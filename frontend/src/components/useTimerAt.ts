import { useEffect, useRef } from "react";

import { appNow } from "../app/sandboxClock";

// setTimeout's longest wait, about 24.8 days; a longer one would fire at once.
const LONGEST_TIMEOUT_MS = 2 ** 31 - 1;

// Calls onReached when the app clock reaches `at` (ms), for a page left open past a moment (#735). Nothing for a
// moment already past or unknown; a new `at` replaces the timer, and leaving the page clears it.
export function useTimerAt(at: number | null, onReached: () => void) {
  const onReachedRef = useRef(onReached);
  useEffect(() => {
    onReachedRef.current = onReached;
  });

  useEffect(() => {
    const wait = at === null ? Number.NaN : at - appNow();
    // shortcut: a moment over 24 days away gets no timer; a page left open that long catches up on its next focus.
    if (!(wait > 0 && wait <= LONGEST_TIMEOUT_MS)) {
      return;
    }
    const timer = window.setTimeout(() => onReachedRef.current(), wait);
    return () => window.clearTimeout(timer);
  }, [at]);
}
