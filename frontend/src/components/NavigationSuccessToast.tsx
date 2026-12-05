import { useLocation } from "react-router-dom";

import { ToastNotification } from "./ToastNotification";

// Shows the success message an action passed with its navigation, on the page it went to (#361).
export function NavigationSuccessToast() {
  const location = useLocation();
  const state: unknown = location.state;
  const message =
    state && typeof state === "object" && "successMessage" in state && typeof state.successMessage === "string"
      ? state.successMessage
      : null;
  return message ? (
    <ToastNotification key={location.key} tone="success">
      {message}
    </ToastNotification>
  ) : null;
}
