import { useEffect, useRef, type KeyboardEvent } from "react";

interface DialogFocusOptions {
  // Where focus goes on close when the element that opened the dialog is gone.
  fallbackFocus?: () => HTMLElement | null;
  isOpen: boolean;
  isPending?: boolean;
  onClose?: () => void;
}

// A modal dialog's keyboard behavior: focus moves in on open and back to the opener on close, Tab stays inside, and
// Escape closes it unless isPending. Put both results on the dialog element, with tabIndex={-1}.
export function useDialogFocus({ fallbackFocus, isOpen, isPending = false, onClose }: DialogFocusOptions) {
  const dialogRef = useRef<HTMLElement>(null);
  const fallbackFocusRef = useRef(fallbackFocus);
  useEffect(() => {
    fallbackFocusRef.current = fallbackFocus;
  });

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusable = getFocusableElements(dialogRef.current);
    (focusable[0] ?? dialogRef.current)?.focus();

    return () => {
      if (opener?.isConnected) {
        opener.focus();
      } else {
        fallbackFocusRef.current?.()?.focus();
      }
    };
  }, [isOpen]);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      if (!isPending) {
        onClose?.();
      }
      return;
    }

    if (event.key !== "Tab") {
      return;
    }

    const focusable = getFocusableElements(dialogRef.current);
    if (focusable.length === 0) {
      event.preventDefault();
      dialogRef.current?.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable.at(-1)!;
    const active = document.activeElement;
    // From the dialog itself or a tabIndex=-1 element in it, native Tab could leave the dialog,
    // so move to the neighbouring candidate in document order, wrapping at the edges.
    if (!focusable.includes(active as HTMLElement)) {
      event.preventDefault();
      const neighbour =
        active && dialogRef.current?.contains(active) ? adjacentCandidate(focusable, active, event.shiftKey) : undefined;
      (neighbour ?? (event.shiftKey ? last : first)).focus();
      return;
    }

    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }

  return { dialogRef, handleKeyDown };
}

function adjacentCandidate(focusable: HTMLElement[], from: Element, backwards: boolean): HTMLElement | undefined {
  if (!backwards) {
    // Descendants count as following, so from the dialog root this is the first candidate.
    return focusable.find((candidate) => (from.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
  }
  return focusable
    .filter((candidate) => {
      const position = from.compareDocumentPosition(candidate);
      return (position & Node.DOCUMENT_POSITION_PRECEDING) !== 0 && (position & Node.DOCUMENT_POSITION_CONTAINS) === 0;
    })
    .at(-1);
}

function getFocusableElements(dialog: HTMLElement | null): HTMLElement[] {
  if (!dialog) {
    return [];
  }

  // `:disabled` also covers controls inside a disabled fieldset, which have no `disabled` attribute.
  const enabled = Array.from(
    dialog.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
  ).filter((element) => !element.matches(":disabled"));

  // Tab stops once per radio group, on its checked radio (or its first one when none is checked).
  return enabled.filter((element) => {
    if (!(element instanceof HTMLInputElement) || element.type !== "radio" || !element.name) {
      return true;
    }
    const group = enabled.filter(
      (other): other is HTMLInputElement =>
        other instanceof HTMLInputElement && other.type === "radio" && other.name === element.name
    );
    return element === (group.find((radio) => radio.checked) ?? group[0]);
  });
}
