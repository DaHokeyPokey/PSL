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
    if (at === null || !(at > appNow())) {
      return;
    }
    const target = at;
    let timer = 0;
    // A longer wait goes in steps, and each step checks the clock again, so the call never comes early.
    function waitForTarget() {
      const wait = target - appNow();
      if (wait > 0) {
        timer = window.setTimeout(waitForTarget, Math.min(wait, LONGEST_TIMEOUT_MS));
      } else {
        onReachedRef.current();
      }
    }
    waitForTarget();
    return () => window.clearTimeout(timer);
  }, [at]);
}
