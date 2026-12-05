import { useEffect, useId, type ReactNode } from "react";
import { useBlocker } from "react-router-dom";

import { ConfirmationDialog } from "./ConfirmationDialog";

// Warns before unsaved changes are dropped (#361): a dialog for in-app navigation to another page,
// the browser's own prompt for refresh, close and typed URLs. Call it once per page; render what it returns.
export function useUnsavedChangesWarning(isDirty: boolean, label: string): ReactNode {
  const headingId = useId();
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) => isDirty && currentLocation.pathname !== nextLocation.pathname
  );

  useEffect(() => {
    if (!isDirty) {
      return undefined;
    }
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isDirty]);

  const stay = () => blocker.reset?.();

  return (
    <ConfirmationDialog
      actions={
        <>
          <button className="button" onClick={stay} type="button">
            Stay
          </button>
          <button className="button is-danger" onClick={() => blocker.proceed?.()} type="button">
            Leave without saving
          </button>
        </>
      }
      headingId={headingId}
      isOpen={blocker.state === "blocked"}
      onClose={stay}
      title="Leave without saving?"
    >
      <p>You have unsaved changes to {label}. Leave without saving?</p>
    </ConfirmationDialog>
  );
}
