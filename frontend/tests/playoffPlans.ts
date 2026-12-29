import { addDays } from "../src/app/formatTime";

// Each bracket size's matches as the server plans them (backend `_planned_matches`), for the playoff page's tests
// (#746): [label, round, stage, player one, player two, winner's place, loser's place]. A player is a seed number,
// or "W:label" / "L:label" for the winner or loser of that match.
export type PlannedSlot = number | string;
export type PlannedMatch = [string, number, string, PlannedSlot, PlannedSlot, number | null, number | null];

export const PLAYOFF_PLANS: Record<number, PlannedMatch[]> = {
  2: [
    ["Championship", 1, "championship", 1, 2, 1, 2],
  ],
  3: [
    ["Play-in", 1, "play_in", 2, 3, null, 3],
    ["Championship", 2, "championship", 1, "W:Play-in", 1, 2],
  ],
  4: [
    ["Semifinal 1", 1, "championship", 1, 4, null, null],
    ["Semifinal 2", 1, "championship", 2, 3, null, null],
    ["Championship", 2, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 2, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
  ],
  5: [
    ["Play-in", 1, "play_in", 4, 5, null, 5],
    ["Semifinal 1", 2, "championship", 1, "W:Play-in", null, null],
    ["Semifinal 2", 2, "championship", 2, 3, null, null],
    ["Championship", 3, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 3, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
  ],
  6: [
    ["Quarterfinal 1", 1, "championship", 3, 6, null, null],
    ["Quarterfinal 2", 1, "championship", 4, 5, null, null],
    ["Semifinal 1", 2, "championship", 1, "W:Quarterfinal 1", null, null],
    ["Semifinal 2", 2, "championship", 2, "W:Quarterfinal 2", null, null],
    ["Championship", 3, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 3, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 3, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", 5, 6],
  ],
  7: [
    ["Play-in", 1, "play_in", 6, 7, null, 7],
    ["Quarterfinal 1", 2, "championship", 3, "W:Play-in", null, null],
    ["Quarterfinal 2", 2, "championship", 4, 5, null, null],
    ["Semifinal 1", 3, "championship", 1, "W:Quarterfinal 1", null, null],
    ["Semifinal 2", 3, "championship", 2, "W:Quarterfinal 2", null, null],
    ["Championship", 4, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 4, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 4, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", 5, 6],
  ],
  8: [
    ["Quarterfinal 1", 1, "championship", 1, 8, null, null],
    ["Quarterfinal 2", 1, "championship", 4, 5, null, null],
    ["Quarterfinal 3", 1, "championship", 2, 7, null, null],
    ["Quarterfinal 4", 1, "championship", 3, 6, null, null],
    ["Semifinal 1", 2, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 2, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 2, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 2, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["Championship", 3, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 3, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 3, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 3, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
  ],
  9: [
    ["Play-in", 1, "play_in", 8, 9, null, 9],
    ["Quarterfinal 1", 2, "championship", 1, "W:Play-in", null, null],
    ["Quarterfinal 2", 2, "championship", 4, 5, null, null],
    ["Quarterfinal 3", 2, "championship", 2, 7, null, null],
    ["Quarterfinal 4", 2, "championship", 3, 6, null, null],
    ["Semifinal 1", 3, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 3, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 3, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 3, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["Championship", 4, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 4, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 4, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 4, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
  ],
  10: [
    ["First Round 1", 1, "championship", 8, 9, null, null],
    ["First Round 2", 1, "championship", 7, 10, null, null],
    ["Quarterfinal 1", 2, "championship", 1, "W:First Round 1", null, null],
    ["Quarterfinal 2", 2, "championship", 4, 5, null, null],
    ["Quarterfinal 3", 2, "championship", 2, "W:First Round 2", null, null],
    ["Quarterfinal 4", 2, "championship", 3, 6, null, null],
    ["Semifinal 1", 3, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 3, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 3, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 3, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["Championship", 4, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 4, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 4, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 4, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 4, "placement", "L:First Round 1", "L:First Round 2", 9, 10],
  ],
  11: [
    ["Play-in", 1, "play_in", 10, 11, null, 11],
    ["First Round 1", 2, "championship", 8, 9, null, null],
    ["First Round 2", 2, "championship", 7, "W:Play-in", null, null],
    ["Quarterfinal 1", 3, "championship", 1, "W:First Round 1", null, null],
    ["Quarterfinal 2", 3, "championship", 4, 5, null, null],
    ["Quarterfinal 3", 3, "championship", 2, "W:First Round 2", null, null],
    ["Quarterfinal 4", 3, "championship", 3, 6, null, null],
    ["Semifinal 1", 4, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 4, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 4, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 4, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["Championship", 5, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 5, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 5, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 5, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 5, "placement", "L:First Round 1", "L:First Round 2", 9, 10],
  ],
  12: [
    ["First Round 1", 1, "championship", 8, 9, null, null],
    ["First Round 2", 1, "championship", 5, 12, null, null],
    ["First Round 3", 1, "championship", 7, 10, null, null],
    ["First Round 4", 1, "championship", 6, 11, null, null],
    ["Quarterfinal 1", 2, "championship", 1, "W:First Round 1", null, null],
    ["Quarterfinal 2", 2, "championship", 4, "W:First Round 2", null, null],
    ["Quarterfinal 3", 2, "championship", 2, "W:First Round 3", null, null],
    ["Quarterfinal 4", 2, "championship", 3, "W:First Round 4", null, null],
    ["Semifinal 1", 3, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 3, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 3, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 3, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["9th Place Semifinal 1", 3, "placement", "L:First Round 1", "L:First Round 2", null, null],
    ["9th Place Semifinal 2", 3, "placement", "L:First Round 3", "L:First Round 4", null, null],
    ["Championship", 4, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 4, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 4, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 4, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 4, "placement", "W:9th Place Semifinal 1", "W:9th Place Semifinal 2", 9, 10],
    ["11th Place", 4, "placement", "L:9th Place Semifinal 1", "L:9th Place Semifinal 2", 11, 12],
  ],
  13: [
    ["Play-in", 1, "play_in", 12, 13, null, 13],
    ["First Round 1", 2, "championship", 8, 9, null, null],
    ["First Round 2", 2, "championship", 5, "W:Play-in", null, null],
    ["First Round 3", 2, "championship", 7, 10, null, null],
    ["First Round 4", 2, "championship", 6, 11, null, null],
    ["Quarterfinal 1", 3, "championship", 1, "W:First Round 1", null, null],
    ["Quarterfinal 2", 3, "championship", 4, "W:First Round 2", null, null],
    ["Quarterfinal 3", 3, "championship", 2, "W:First Round 3", null, null],
    ["Quarterfinal 4", 3, "championship", 3, "W:First Round 4", null, null],
    ["Semifinal 1", 4, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 4, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 4, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 4, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["9th Place Semifinal 1", 4, "placement", "L:First Round 1", "L:First Round 2", null, null],
    ["9th Place Semifinal 2", 4, "placement", "L:First Round 3", "L:First Round 4", null, null],
    ["Championship", 5, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 5, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 5, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 5, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 5, "placement", "W:9th Place Semifinal 1", "W:9th Place Semifinal 2", 9, 10],
    ["11th Place", 5, "placement", "L:9th Place Semifinal 1", "L:9th Place Semifinal 2", 11, 12],
  ],
  14: [
    ["First Round 1", 1, "championship", 8, 9, null, null],
    ["First Round 2", 1, "championship", 4, 13, null, null],
    ["First Round 3", 1, "championship", 5, 12, null, null],
    ["First Round 4", 1, "championship", 7, 10, null, null],
    ["First Round 5", 1, "championship", 3, 14, null, null],
    ["First Round 6", 1, "championship", 6, 11, null, null],
    ["Quarterfinal 1", 2, "championship", 1, "W:First Round 1", null, null],
    ["Quarterfinal 2", 2, "championship", "W:First Round 2", "W:First Round 3", null, null],
    ["Quarterfinal 3", 2, "championship", 2, "W:First Round 4", null, null],
    ["Quarterfinal 4", 2, "championship", "W:First Round 5", "W:First Round 6", null, null],
    ["9th Place Quarterfinal 1", 2, "placement", "L:First Round 2", "L:First Round 3", null, null],
    ["9th Place Quarterfinal 2", 2, "placement", "L:First Round 5", "L:First Round 6", null, null],
    ["Semifinal 1", 3, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 3, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 3, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 3, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["9th Place Semifinal 1", 3, "placement", "L:First Round 1", "W:9th Place Quarterfinal 1", null, null],
    ["9th Place Semifinal 2", 3, "placement", "L:First Round 4", "W:9th Place Quarterfinal 2", null, null],
    ["Championship", 4, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 4, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 4, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 4, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 4, "placement", "W:9th Place Semifinal 1", "W:9th Place Semifinal 2", 9, 10],
    ["11th Place", 4, "placement", "L:9th Place Semifinal 1", "L:9th Place Semifinal 2", 11, 12],
    ["13th Place", 4, "placement", "L:9th Place Quarterfinal 1", "L:9th Place Quarterfinal 2", 13, 14],
  ],
  15: [
    ["Play-in", 1, "play_in", 14, 15, null, 15],
    ["First Round 1", 2, "championship", 8, 9, null, null],
    ["First Round 2", 2, "championship", 4, 13, null, null],
    ["First Round 3", 2, "championship", 5, 12, null, null],
    ["First Round 4", 2, "championship", 7, 10, null, null],
    ["First Round 5", 2, "championship", 3, "W:Play-in", null, null],
    ["First Round 6", 2, "championship", 6, 11, null, null],
    ["Quarterfinal 1", 3, "championship", 1, "W:First Round 1", null, null],
    ["Quarterfinal 2", 3, "championship", "W:First Round 2", "W:First Round 3", null, null],
    ["Quarterfinal 3", 3, "championship", 2, "W:First Round 4", null, null],
    ["Quarterfinal 4", 3, "championship", "W:First Round 5", "W:First Round 6", null, null],
    ["9th Place Quarterfinal 1", 3, "placement", "L:First Round 2", "L:First Round 3", null, null],
    ["9th Place Quarterfinal 2", 3, "placement", "L:First Round 5", "L:First Round 6", null, null],
    ["Semifinal 1", 4, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 4, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 4, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 4, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["9th Place Semifinal 1", 4, "placement", "L:First Round 1", "W:9th Place Quarterfinal 1", null, null],
    ["9th Place Semifinal 2", 4, "placement", "L:First Round 4", "W:9th Place Quarterfinal 2", null, null],
    ["Championship", 5, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 5, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 5, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 5, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 5, "placement", "W:9th Place Semifinal 1", "W:9th Place Semifinal 2", 9, 10],
    ["11th Place", 5, "placement", "L:9th Place Semifinal 1", "L:9th Place Semifinal 2", 11, 12],
    ["13th Place", 5, "placement", "L:9th Place Quarterfinal 1", "L:9th Place Quarterfinal 2", 13, 14],
  ],
  16: [
    ["First Round 1", 1, "championship", 1, 16, null, null],
    ["First Round 2", 1, "championship", 8, 9, null, null],
    ["First Round 3", 1, "championship", 4, 13, null, null],
    ["First Round 4", 1, "championship", 5, 12, null, null],
    ["First Round 5", 1, "championship", 2, 15, null, null],
    ["First Round 6", 1, "championship", 7, 10, null, null],
    ["First Round 7", 1, "championship", 3, 14, null, null],
    ["First Round 8", 1, "championship", 6, 11, null, null],
    ["Quarterfinal 1", 2, "championship", "W:First Round 1", "W:First Round 2", null, null],
    ["Quarterfinal 2", 2, "championship", "W:First Round 3", "W:First Round 4", null, null],
    ["Quarterfinal 3", 2, "championship", "W:First Round 5", "W:First Round 6", null, null],
    ["Quarterfinal 4", 2, "championship", "W:First Round 7", "W:First Round 8", null, null],
    ["9th Place Quarterfinal 1", 2, "placement", "L:First Round 1", "L:First Round 2", null, null],
    ["9th Place Quarterfinal 2", 2, "placement", "L:First Round 3", "L:First Round 4", null, null],
    ["9th Place Quarterfinal 3", 2, "placement", "L:First Round 5", "L:First Round 6", null, null],
    ["9th Place Quarterfinal 4", 2, "placement", "L:First Round 7", "L:First Round 8", null, null],
    ["Semifinal 1", 3, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 3, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 3, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 3, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["9th Place Semifinal 1", 3, "placement", "W:9th Place Quarterfinal 1", "W:9th Place Quarterfinal 2", null, null],
    ["9th Place Semifinal 2", 3, "placement", "W:9th Place Quarterfinal 3", "W:9th Place Quarterfinal 4", null, null],
    ["13th Place Semifinal 1", 3, "placement", "L:9th Place Quarterfinal 1", "L:9th Place Quarterfinal 2", null, null],
    ["13th Place Semifinal 2", 3, "placement", "L:9th Place Quarterfinal 3", "L:9th Place Quarterfinal 4", null, null],
    ["Championship", 4, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 4, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 4, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 4, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 4, "placement", "W:9th Place Semifinal 1", "W:9th Place Semifinal 2", 9, 10],
    ["11th Place", 4, "placement", "L:9th Place Semifinal 1", "L:9th Place Semifinal 2", 11, 12],
    ["13th Place", 4, "placement", "W:13th Place Semifinal 1", "W:13th Place Semifinal 2", 13, 14],
    ["15th Place", 4, "placement", "L:13th Place Semifinal 1", "L:13th Place Semifinal 2", 15, 16],
  ],
  17: [
    ["Play-in", 1, "play_in", 16, 17, null, 17],
    ["First Round 1", 2, "championship", 1, "W:Play-in", null, null],
    ["First Round 2", 2, "championship", 8, 9, null, null],
    ["First Round 3", 2, "championship", 4, 13, null, null],
    ["First Round 4", 2, "championship", 5, 12, null, null],
    ["First Round 5", 2, "championship", 2, 15, null, null],
    ["First Round 6", 2, "championship", 7, 10, null, null],
    ["First Round 7", 2, "championship", 3, 14, null, null],
    ["First Round 8", 2, "championship", 6, 11, null, null],
    ["Quarterfinal 1", 3, "championship", "W:First Round 1", "W:First Round 2", null, null],
    ["Quarterfinal 2", 3, "championship", "W:First Round 3", "W:First Round 4", null, null],
    ["Quarterfinal 3", 3, "championship", "W:First Round 5", "W:First Round 6", null, null],
    ["Quarterfinal 4", 3, "championship", "W:First Round 7", "W:First Round 8", null, null],
    ["9th Place Quarterfinal 1", 3, "placement", "L:First Round 1", "L:First Round 2", null, null],
    ["9th Place Quarterfinal 2", 3, "placement", "L:First Round 3", "L:First Round 4", null, null],
    ["9th Place Quarterfinal 3", 3, "placement", "L:First Round 5", "L:First Round 6", null, null],
    ["9th Place Quarterfinal 4", 3, "placement", "L:First Round 7", "L:First Round 8", null, null],
    ["Semifinal 1", 4, "championship", "W:Quarterfinal 1", "W:Quarterfinal 2", null, null],
    ["Semifinal 2", 4, "championship", "W:Quarterfinal 3", "W:Quarterfinal 4", null, null],
    ["5th Place Semifinal 1", 4, "placement", "L:Quarterfinal 1", "L:Quarterfinal 2", null, null],
    ["5th Place Semifinal 2", 4, "placement", "L:Quarterfinal 3", "L:Quarterfinal 4", null, null],
    ["9th Place Semifinal 1", 4, "placement", "W:9th Place Quarterfinal 1", "W:9th Place Quarterfinal 2", null, null],
    ["9th Place Semifinal 2", 4, "placement", "W:9th Place Quarterfinal 3", "W:9th Place Quarterfinal 4", null, null],
    ["13th Place Semifinal 1", 4, "placement", "L:9th Place Quarterfinal 1", "L:9th Place Quarterfinal 2", null, null],
    ["13th Place Semifinal 2", 4, "placement", "L:9th Place Quarterfinal 3", "L:9th Place Quarterfinal 4", null, null],
    ["Championship", 5, "championship", "W:Semifinal 1", "W:Semifinal 2", 1, 2],
    ["3rd Place", 5, "placement", "L:Semifinal 1", "L:Semifinal 2", 3, 4],
    ["5th Place", 5, "placement", "W:5th Place Semifinal 1", "W:5th Place Semifinal 2", 5, 6],
    ["7th Place", 5, "placement", "L:5th Place Semifinal 1", "L:5th Place Semifinal 2", 7, 8],
    ["9th Place", 5, "placement", "W:9th Place Semifinal 1", "W:9th Place Semifinal 2", 9, 10],
    ["11th Place", 5, "placement", "L:9th Place Semifinal 1", "L:9th Place Semifinal 2", 11, 12],
    ["13th Place", 5, "placement", "W:13th Place Semifinal 1", "W:13th Place Semifinal 2", 13, 14],
    ["15th Place", 5, "placement", "L:13th Place Semifinal 1", "L:13th Place Semifinal 2", 15, 16],
  ],
};

export interface PlannedBracketOptions {
  // Each round's first day: round n starts a week after round n - 1 (#746).
  firstRoundStart?: string;
  // Results in play order: the match's label, the winning slot and each slot's games won.
  results?: Array<[label: string, winner: 1 | 2, games?: [number, number]]>;
  // Seed n is player-n unless given here.
  seedUserIds?: Record<number, string>;
  status?: "draft" | "finalized" | "published";
}

type PlannedMatchJson = Record<string, unknown> & {
  id: string;
  label: string;
  loser_to_match_id: string | null;
  loser_to_slot: string | null;
  winner_to_match_id: string | null;
  winner_to_slot: string | null;
};

export function plannedSeedUserId(seedNumber: number, options: PlannedBracketOptions = {}): string {
  return options.seedUserIds?.[seedNumber] ?? `player-${seedNumber}`;
}

// A bracket as the server answers it, with each match's routing and round dates, and the given results carried to the
// matches they feed.
export function plannedBracketEnvelope(size: number, options: PlannedBracketOptions = {}) {
  const plan = PLAYOFF_PLANS[size];
  const status = options.status ?? "published";
  const idOf = (label: string) => `playoff-match-${plan.findIndex(([planned]) => planned === label) + 1}`;
  const seedOf = (player: PlannedSlot) => (typeof player === "number" ? player : null);
  const userOf = (player: PlannedSlot) => (typeof player === "number" ? plannedSeedUserId(player, options) : null);
  const matches: PlannedMatchJson[] = plan.map(([label, round, stage, one, two, winnerPlace, loserPlace], index) => {
    const start = options.firstRoundStart ? addDays(options.firstRoundStart, (round - 1) * 7) : null;
    return {
      id: `playoff-match-${index + 1}`,
      round_number: round,
      match_number: index + 1,
      label,
      bracket_stage: stage,
      match_id: null,
      player_one_seed_number: seedOf(one),
      player_one_user_id: userOf(one),
      player_two_seed_number: seedOf(two),
      player_two_user_id: userOf(two),
      winner_user_id: null,
      loser_user_id: null,
      winner_place: winnerPlace,
      loser_place: loserPlace,
      winner_to_match_id: null,
      winner_to_slot: null,
      loser_to_match_id: null,
      loser_to_slot: null,
      agreed_match_time_at: null,
      agreed_match_date: null,
      agreed_match_time_set_by_user_id: null,
      result_status: null,
      player_one_game_wins: null,
      player_two_game_wins: null,
      round_start_date: start,
      round_end_date: start ? addDays(start, 6) : null
    };
  });
  const byId = new Map(matches.map((match) => [match.id, match]));
  for (const [index, [, , , one, two]] of plan.entries()) {
    for (const [slot, player] of [["player_one", one], ["player_two", two]] as const) {
      if (typeof player === "string") {
        const source = byId.get(idOf(player.slice(2))) as PlannedMatchJson;
        const outcome = player.startsWith("W:") ? "winner" : "loser";
        source[`${outcome}_to_match_id`] = matches[index].id;
        source[`${outcome}_to_slot`] = slot;
      }
    }
  }
  for (const [label, winner, games] of options.results ?? []) {
    const match = byId.get(idOf(label)) as PlannedMatchJson;
    const [winning, losing] = winner === 1 ? ["player_one", "player_two"] : ["player_two", "player_one"];
    match.winner_user_id = match[`${winning}_user_id`];
    match.loser_user_id = match[`${losing}_user_id`];
    match.result_status = "confirmed";
    [match.player_one_game_wins, match.player_two_game_wins] = games ?? [null, null];
    for (const [outcome, from] of [["winner", winning], ["loser", losing]] as const) {
      const next = byId.get(match[`${outcome}_to_match_id`] as string);
      const nextSlot = match[`${outcome}_to_slot`];
      if (next && nextSlot) {
        next[`${nextSlot}_user_id`] = match[`${from}_user_id`];
        next[`${nextSlot}_seed_number`] = match[`${from}_seed_number`];
      }
    }
  }
  for (const match of matches) {
    // A bracket match has its schedule match, and so its match page, once both players are known; a draft's too.
    match.match_id = match.player_one_user_id && match.player_two_user_id ? `match-${match.match_number}` : null;
  }
  const finalized = status === "finalized";
  const placeOf = (userId: string) =>
    matches.find((match) => match.winner_user_id === userId && match.winner_place !== null)?.winner_place ??
    matches.find((match) => match.loser_user_id === userId && match.loser_place !== null)?.loser_place ??
    null;
  return {
    playoff_bracket: {
      id: "bracket-1",
      season_id: "season-1",
      status,
      size,
      schedule: {
        id: "playoff-schedule-1",
        season_id: "season-1",
        kind: "playoff",
        status: status === "draft" ? "draft" : "published",
        version: 1,
        published_at: status === "draft" ? null : "2026-09-05T12:00:00Z"
      },
      generated_at: "2026-09-01T12:00:00Z",
      generated_by_user_id: "user-1",
      published_at: status === "draft" ? null : "2026-09-05T12:00:00Z",
      published_by_user_id: status === "draft" ? null : "user-1",
      finalized_at: finalized ? "2026-10-03T12:00:00Z" : null,
      finalized_by_user_id: finalized ? "user-1" : null,
      reopened_at: null,
      reopened_by_user_id: null,
      champion_user_id: finalized ? (matches.find((match) => match.winner_place === 1)?.winner_user_id ?? null) : null,
      seeds: Array.from({ length: size }, (_, index) => {
        const userId = plannedSeedUserId(index + 1, options);
        return {
          id: `seed-${index + 1}`,
          seed_number: index + 1,
          user_id: userId,
          season_participant_id: `participant-${userId}`,
          final_place: finalized ? placeOf(userId) : null,
          final_label: null
        };
      }),
      matches,
      warnings: []
    }
  };
}

// The season's players for a planned bracket: Player n, and Planeswalker for the signed-in user-1.
export function plannedParticipantsResponse(size: number, options: PlannedBracketOptions = {}) {
  return {
    items: Array.from({ length: size }, (_, index) => {
      const userId = plannedSeedUserId(index + 1, options);
      return {
        id: `participant-${userId}`,
        user: {
          id: userId,
          username: `player${index + 1}`,
          display_name: userId === "user-1" ? "Planeswalker" : `Player ${index + 1}`
        },
        role: "member",
        status: "active",
        joined_via: "invite_acceptance",
        joined_at: "2026-05-25T12:00:00Z",
        removed_at: null,
        available_actions: []
      };
    }),
    pending_invites: [],
    capabilities: { can_invite_users: false, can_remove_participants: false },
    pagination: { limit: 50, offset: 0, has_more: false }
  };
}

// The frozen regular season for a planned bracket: seed n finished nth, with (size - n) wins.
export function plannedSnapshotEnvelope(size: number, options: PlannedBracketOptions = {}) {
  const players = Array.from({ length: size }, (_, index) => {
    const userId = plannedSeedUserId(index + 1, options);
    return {
      user_id: userId,
      username: `player${index + 1}`,
      display_name: userId === "user-1" ? "Planeswalker" : `Player ${index + 1}`
    };
  });
  return {
    captured_at: "2026-09-05T04:03:00Z",
    regular_season_snapshot: {
      season: {
        id: "season-1",
        name: "Friday Sealed",
        status: "active",
        season_start_date: "2026-06-06",
        season_end_date: "2026-08-29",
        week_start_day: "saturday",
        business_timezone: "America/New_York",
        regular_season_finalized_at: "2026-09-05T04:03:00Z",
        playoffs_finalized_at: null
      },
      standings: players.map((player, index) => ({
        ...player,
        rank: index + 1,
        match_record: `${size - index - 1}-${index}`,
        game_wins: 2 * (size - index - 1),
        total_points: 3 * (size - index - 1),
        power_ranking: "-"
      })),
      leaderboard: players.map((player, index) => ({
        ...player,
        seed_number: index + 1,
        match_record: `${size - index - 1}-${index}`,
        total_points: 3 * (size - index - 1),
        power_ranking: "-"
      })),
      matches: [],
      participants: players.map(({ user_id, username, display_name }) => ({ user_id, username, display_name }))
    }
  };
}
