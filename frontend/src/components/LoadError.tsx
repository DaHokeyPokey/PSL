import { AlertCircle } from "lucide-react";

// A failed load: the mockups' error strip with Try again at its end. Home's (#744) and the Commissioner dashboard's (#723).
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="psl-match-inline is-error" role="alert">
      <AlertCircle aria-hidden="true" size={16} />
      <span>{message}</span>
      <button className="button is-small" onClick={onRetry} type="button">
        Try again
      </button>
    </div>
  );
}
