import type { SeasonDetail } from "../../api/seasons";

// The season's symbol: its set's code, else its name's initials.
export function seasonEmblem(season: Pick<SeasonDetail, "name" | "selectedSet">): string {
  if (season.selectedSet) {
    return season.selectedSet.code.toUpperCase();
  }
  return season.name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 3)
    .toUpperCase();
}
