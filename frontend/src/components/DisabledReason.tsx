// Why a control is off; the control points at it with aria-describedby.
export function DisabledReason({ id, reason }: { id: string; reason: string }) {
  return (
    <p className="psl-admin-sync-help" id={id}>
      {reason}
    </p>
  );
}
