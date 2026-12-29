export interface SeasonInfoRow {
  label: string;
  value: string;
  // A second line under the value.
  detail?: string;
}

// A season's facts in small boxes, the mockups' .kv: the Season and playoff pages and an open row of
// Upcoming Seasons.
export function SeasonInfoList({
  className = "psl-season-info-grid",
  rows
}: {
  className?: string;
  rows: SeasonInfoRow[];
}) {
  return (
    <dl className={className}>
      {rows.map((row) => (
        <div className="psl-season-info-item" key={row.label}>
          <dt>{row.label}</dt>
          <dd>{row.value}</dd>
          {row.detail ? <dd>{row.detail}</dd> : null}
        </div>
      ))}
    </dl>
  );
}
