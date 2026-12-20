// The latest week started by today's league date, else the first, as the profile and the server's week label count it
// (#514). Weeks come in order; one without a start date has not started. The Season page, Home and the Commissioner
// dashboard open on it (#723).
export function findCurrentWeek<Week extends { roundStartDate: string | null }>(
  weeks: Week[],
  today: string
): Week | null {
  return (
    weeks.filter((week) => week.roundStartDate !== null && week.roundStartDate <= today).at(-1) ?? weeks[0] ?? null
  );
}
