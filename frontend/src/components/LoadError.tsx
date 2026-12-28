import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

// A failed load: the mockups' error strip with Try again at its end, and a page's own way back after it (#746). Home's
// (#744) and the Commissioner dashboard's (#723).
export function LoadError({
  children,
  message,
  onRetry
}: {
  children?: ReactNode;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="psl-match-inline is-error" role="alert">
      <AlertCircle aria-hidden="true" size={16} />
      <span>{message}</span>
      <button className="button is-small" onClick={onRetry} type="button">
        Try again
      </button>
      {children}
    </div>
  );
}
