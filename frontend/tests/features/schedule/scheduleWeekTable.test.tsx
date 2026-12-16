import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { SeasonSchedule } from "../../../src/api/seasons";
import {
  ScheduleWeekTable,
  buildScheduleWeeks,
  formatScheduleWeekLabel
} from "../../../src/features/schedule/ScheduleWeekTable";

describe("formatScheduleWeekLabel", () => {
  it("calls a regular-season round a Week and leaves playoff labels alone (#686)", () => {
    expect(formatScheduleWeekLabel("Round 3")).toBe("Week 3");
    expect(formatScheduleWeekLabel("Week 3")).toBe("Week 3");
    expect(formatScheduleWeekLabel("Playoff Round 1")).toBe("Playoff Round 1");
    expect(formatScheduleWeekLabel("First Round")).toBe("First Round");
    expect(formatScheduleWeekLabel("Final")).toBe("Final");
  });
});

describe("buildScheduleWeeks", () => {
  it("labels the server's rounds as Weeks (#686)", () => {
    const schedule = {
      matches: [],
      rounds: [
        { id: "round-1", label: "Round 1", roundNumber: 1, roundStartDate: "2026-06-06" },
        { id: "round-2", label: "Round 2", roundNumber: 2, roundStartDate: "2026-06-13" }
      ]
    } as unknown as SeasonSchedule;

    expect(buildScheduleWeeks(schedule).map((week) => week.label)).toEqual(["Week 1", "Week 2"]);
  });
});

describe("ScheduleWeekTable", () => {
  it("says when there are no weeks (#686)", () => {
    render(<ScheduleWeekTable disabled={false} onPageChange={() => {}} pageIndex={0} weeks={[]} />);

    expect(screen.getByText("No weeks scheduled.")).toBeTruthy();
  });
});
