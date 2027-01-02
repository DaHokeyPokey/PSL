import { useEffect, useRef } from "react";

/**
 * Calls `onReturn` when the player comes back to the tab: the window takes the focus, or the page shows again (#943).
 * Each event calls it, so one return can call it twice; a caller keeps only its newest load's answer.
 */
export function useRefreshOnReturn(onReturn: () => void) {
  // The newest callback, so the listeners stay in place while the page renders.
  const onReturnRef = useRef(onReturn);
  useEffect(() => {
    onReturnRef.current = onReturn;
  });

  useEffect(() => {
    const refresh = () => onReturnRef.current();
    const refreshWhenShown = () => {
      if (document.visibilityState === "visible") {
        refresh();
      }
    };

    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenShown);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refreshWhenShown);
    };
  }, []);
}
