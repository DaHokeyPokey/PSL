import { useEffect, useId, useRef, type ReactNode } from "react";
import { type Location, useBlocker } from "react-router-dom";

import { ConfirmationDialog } from "./ConfirmationDialog";

export interface UnsavedChanges {
  label: string;
  // Lets the next navigation leave without the page's own prompt, for an action that already asked.
  allowLeaving: () => void;
}

// The page with unsaved changes right now; there is one warning per page.
let activeUnsavedChanges: UnsavedChanges | null = null;

// What is unsaved right now, for actions outside the page that drop it, such as Sign out (#361).
export function currentUnsavedChanges(): UnsavedChanges | null {
  return activeUnsavedChanges;
}

export function leaveWarningMessage(label: string): string {
  return `You have unsaved changes to ${label}. Leave without saving?`;
}

// Warns before unsaved changes are dropped (#361): a dialog for in-app navigation to another page,
// the browser's own prompt for refresh, close and typed URLs. Call it once per page; render what it returns.
// message replaces the dialog's own wording, for a page that names what is unsaved its own way. dropsWithinPage says
// which moves within the page drop the changes too, such as leaving Profile's Settings tab (#707).
export function useUnsavedChangesWarning(
  isDirty: boolean,
  label: string,
  message?: string,
  dropsWithinPage?: (currentLocation: Location, nextLocation: Location) => boolean
): ReactNode {
  const headingId = useId();
  const isLeavingRef = useRef(false);
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      isDirty &&
      !isLeavingRef.current &&
      (currentLocation.pathname !== nextLocation.pathname || (dropsWithinPage?.(currentLocation, nextLocation) ?? false))
  );

  useEffect(() => {
    if (!isDirty) {
      // The changes it let go are gone: later edits on the same page warn again (#594).
      isLeavingRef.current = false;
      return undefined;
    }
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      // Browsers before the preventDefault form (Chrome 119) ask only when returnValue is set (#475).
      event.returnValue = true;
    }
    const unsaved: UnsavedChanges = {
      label,
      allowLeaving: () => {
        isLeavingRef.current = true;
      }
    };
    activeUnsavedChanges = unsaved;
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      if (activeUnsavedChanges === unsaved) {
        activeUnsavedChanges = null;
      }
    };
  }, [isDirty, label]);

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
      <p>{message ?? leaveWarningMessage(label)}</p>
    </ConfirmationDialog>
  );
}
