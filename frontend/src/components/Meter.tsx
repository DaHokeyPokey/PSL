// A bar of how much of a limit is used (#702); `isOver` turns it red, where going over is wrong. Its numbers are in the
// text beside it, so screen readers skip it.
export function Meter({ isOver = false, max, value }: { isOver?: boolean; max: number; value: number }) {
  return (
    <span aria-hidden="true" className={isOver ? "psl-meter is-over" : "psl-meter"}>
      <i style={{ width: `${Math.min(100, (value / Math.max(1, max)) * 100)}%` }} />
    </span>
  );
}
