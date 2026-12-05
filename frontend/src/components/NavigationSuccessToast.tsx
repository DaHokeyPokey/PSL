import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { ToastNotification } from "./ToastNotification";

// Shows the success message an action passed with its navigation, on the page it went to (#361).
export function NavigationSuccessToast() {
  const location = useLocation();
  const navigate = useNavigate();
  const [shown, setShown] = useState<{ key: string; message: string } | null>(null);

  useEffect(() => {
    const state: unknown = location.state;
    if (!state || typeof state !== "object" || !("successMessage" in state) || typeof state.successMessage !== "string") {
      return;
    }
    const { successMessage, ...rest } = state;
    setShown({ key: location.key, message: successMessage });
    // Drop it from the history entry, keeping any other state, so a reload or Back doesn't show it again.
    void navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: Object.keys(rest).length > 0 ? rest : null
    });
  }, [location, navigate]);

  return shown ? (
    <ToastNotification key={shown.key} onDismiss={() => setShown(null)} tone="success">
      {shown.message}
    </ToastNotification>
  ) : null;
}
