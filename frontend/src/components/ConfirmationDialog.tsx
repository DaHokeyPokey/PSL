import type { ReactNode } from "react";

interface ConfirmationDialogProps {
  actions: ReactNode;
  children: ReactNode;
  closeAriaLabel?: string;
  headingId: string;
  isOpen: boolean;
  onClose?: () => void;
  title: ReactNode;
}

export function ConfirmationDialog({
  actions,
  children,
  closeAriaLabel,
  headingId,
  isOpen,
  onClose,
  title
}: ConfirmationDialogProps) {
  if (!isOpen) {
    return null;
  }

  return (
    <div className="psl-vault-modal-backdrop">
      <section
        aria-labelledby={headingId}
        aria-modal="true"
        className="psl-vault-modal"
        role="dialog"
      >
        <div className="psl-vault-modal-header">
          <h2 id={headingId}>{title}</h2>
          {closeAriaLabel && onClose ? (
            <button
              aria-label={closeAriaLabel}
              className="psl-vault-modal-close"
              onClick={onClose}
              type="button"
            >
              X
            </button>
          ) : null}
        </div>
        <div className="psl-vault-confirmation-copy">{children}</div>
        <div className="psl-vault-confirmation-actions">{actions}</div>
      </section>
    </div>
  );
}
