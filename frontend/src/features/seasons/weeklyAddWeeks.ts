// Weekly Adds keep their stored week numbers: stored week 1 is the initial pool, Pre-Week 1, and
// stored week N + 1 follows round N's result, as Week N (#451).
export function weeklyAddWeekLabel(weekNumber: number): string {
  return weekNumber <= 1 ? "Pre-Week 1" : `Week ${weekNumber - 1}`;
}
