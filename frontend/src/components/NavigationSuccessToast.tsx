import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

import { ToastNotification, type ToastTone } from "./ToastNotification";

// Shows the message passed with a navigation, on the page it went to: an action's successMessage (#361), or an
// infoMessage that says why the player is there, such as an ended session (#753).
export function NavigationSuccessToast() {
  const location = useLocation();
  const navigate = useNavigate();
  const [shown, setShown] = useState<{ key: string; message: string; tone: ToastTone } | null>(null);

  useEffect(() => {
    const state = location.state as { infoMessage?: unknown; successMessage?: unknown } | null;
    const { infoMessage, successMessage, ...rest } = state ?? {};
    const message = infoMessage ?? successMessage;
    if (typeof message !== "string") {
      return;
    }
    setShown({ key: location.key, message, tone: message === infoMessage ? "info" : "success" });
    // Drop it from the history entry, keeping any other state, so a reload or Back doesn't show it again.
    void navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: true,
      state: Object.keys(rest).length > 0 ? rest : null
    });
  }, [location, navigate]);

  return shown ? (
    <ToastNotification key={shown.key} onDismiss={() => setShown(null)} tone={shown.tone}>
      {shown.message}
    </ToastNotification>
  ) : null;
}
