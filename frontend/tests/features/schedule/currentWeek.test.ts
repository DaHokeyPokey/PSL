import { describe, expect, it } from "vitest";

import { findCurrentWeek } from "../../../src/features/schedule/currentWeek";

describe("findCurrentWeek", () => {
  const weeks = [
    { roundNumber: 1, roundStartDate: "2026-06-06" },
    { roundNumber: 2, roundStartDate: "2026-06-13" },
    { roundNumber: 3, roundStartDate: null },
    { roundNumber: 4, roundStartDate: "2026-06-27" }
  ];

  it.each([
    { day: "before the season", today: "2026-06-01", week: 1 },
    { day: "the day before a week starts", today: "2026-06-12", week: 1 },
    { day: "the day a week starts", today: "2026-06-13", week: 2 },
    { day: "while a week without a start date would run", today: "2026-06-21", week: 2 },
    { day: "after the last week", today: "2026-12-20", week: 4 }
  ])("is Week $week $day", ({ today, week }) => {
    expect(findCurrentWeek(weeks, today)?.roundNumber).toBe(week);
  });

  it("is null without weeks", () => {
    expect(findCurrentWeek([], "2026-06-13")).toBeNull();
  });
});
