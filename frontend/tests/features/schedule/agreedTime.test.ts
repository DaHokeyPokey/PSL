import { describe, expect, it } from "vitest";

import { setViewerTimeZone } from "../../../src/app/formatTime";
import type { MatchRound } from "../../../src/features/results/ResultsViews";
import { type AgreedPick, checkPick, offeredDays, pickedDay } from "../../../src/features/schedule/agreedTime";

// Week 3, Sun, Dec 13 – Sat, Dec 19, 2026: 12:00 AM EST on the 13th to 11:59 PM EST on the 19th.
const WEEK: MatchRound = {
  dates: "Sun, Dec 13 – Sat, Dec 19",
  endsAt: new Date("2026-12-20T04:59:00Z"),
  firstDay: "2026-12-13",
  isPlayoff: false,
  label: "Week 3",
  lastDay: "2026-12-19"
};

function pick(day: string, time: string | null): AgreedPick {
  return { leagueDay: day, time, viewerDay: day };
}

function plain(text: string | null): string | null {
  return text && text.replace(/\s/g, " ");
}

describe("the days the match time picker offers (#795)", () => {
  it.each([
    { days: 7, first: "2026-12-13", last: "2026-12-19", zone: "America/New_York" },
    // Only one and two late hours of the week fall on Sat, Dec 12 there, so the mockup's seven days stand.
    { days: 7, first: "2026-12-13", last: "2026-12-19", zone: "America/Chicago" },
    { days: 7, first: "2026-12-13", last: "2026-12-19", zone: "America/Denver" },
    // The week starts at 9:00 PM on Sat, Dec 12 there (#780).
    { days: 8, first: "2026-12-12", last: "2026-12-19", zone: "America/Los_Angeles" },
    // A Saturday evening in New York is Sunday there.
    { days: 8, first: "2026-12-13", last: "2026-12-20", zone: "Europe/London" },
    { days: 8, first: "2026-12-13", last: "2026-12-20", zone: "Asia/Tokyo" }
  ])("offers $days days in $zone", ({ days, first, last, zone }) => {
    setViewerTimeZone(zone);

    const offered = offeredDays(WEEK, [""]);

    expect([offered.length, offered[0], offered.at(-1)]).toEqual([days, first, last]);
  });

  it.each([
    { days: 7, first: "2026-12-13", last: "2026-12-19", zone: "America/New_York" },
    { days: 8, first: "2026-12-12", last: "2026-12-19", zone: "America/Chicago" },
    { days: 8, first: "2026-12-12", last: "2026-12-19", zone: "America/Denver" },
    { days: 8, first: "2026-12-12", last: "2026-12-19", zone: "America/Los_Angeles" },
    { days: 8, first: "2026-12-13", last: "2026-12-20", zone: "America/Halifax" }
  ])("offers every day the week touches in $zone once Other time… is picked", ({ days, first, last, zone }) => {
    setViewerTimeZone(zone);

    const offered = offeredDays(WEEK, [""], true);

    expect([offered.length, offered[0], offered.at(-1)]).toEqual([days, first, last]);
  });

  it("always offers the saved day, in order", () => {
    setViewerTimeZone("America/Chicago");

    expect(offeredDays(WEEK, ["2026-12-12", "2026-12-15"]).slice(0, 2)).toEqual(["2026-12-12", "2026-12-13"]);
  });
});

describe("what the match time picker may save (#795)", () => {
  it.each([
    { error: null, problem: null, time: "22:59" },
    {
      error: "The week ends Sat, Dec 19 at 10:59 PM CST. Pick an earlier time.",
      problem: "After the week ends",
      time: "23:00"
    }
  ])("checks $time on the week's last day against its New York end", ({ error, problem, time }) => {
    setViewerTimeZone("America/Chicago");

    const checked = checkPick(pick("2026-12-19", time), null, WEEK);

    expect([plain(checked.error), checked.problem]).toEqual([error, problem]);
  });

  it.each([
    { day: "2026-12-12", inside: "23:00", outside: "22:59", problem: "Before the week starts", zone: "America/Chicago" },
    { day: "2026-12-12", inside: "22:00", outside: "21:59", problem: "Before the week starts", zone: "America/Denver" },
    { day: "2026-12-20", inside: "00:59", outside: "01:00", problem: "After the week ends", zone: "America/Halifax" }
  ])("takes $inside but not $outside on a day the week only touches in $zone", ({ day, inside, outside, problem, zone }) => {
    setViewerTimeZone(zone);

    expect(checkPick(pick(day, inside), null, WEEK).problem).toBeNull();
    expect(checkPick(pick(day, outside), null, WEEK).problem).toBe(problem);
    // Just the day is a New York date of the week.
    expect(checkPick(pick(day, ""), null, WEEK).problem).toBe("Outside Week 3");
  });

  it("names the zone of a day whose midnight the clocks skip", () => {
    // Chile's clocks go from 11:59 PM on Sat, Sep 5 to 1:00 AM on Sun, Sep 6, 2026.
    setViewerTimeZone("America/Santiago");
    const week = {
      ...WEEK,
      dates: "Sun, Sep 6 – Sat, Sep 12",
      endsAt: new Date("2026-09-13T03:59:00Z"),
      firstDay: "2026-09-06",
      lastDay: "2026-09-12"
    };

    const skipped = checkPick(pick("2026-09-06", "00:30"), null, week);

    expect([plain(skipped.error), skipped.problem]).toEqual([
      "12:30 AM doesn't exist on Sun, Sep 6 in GMT-3 because the clocks change. Pick another time.",
      "The clocks skip this time"
    ]);
    expect(checkPick(pick("2026-09-06", "01:30"), null, week).problem).toBeNull();
  });

  it("names a playoff round, not a week", () => {
    setViewerTimeZone("America/Chicago");

    const checked = checkPick(pick("2026-12-19", "23:00"), null, { ...WEEK, isPlayoff: true, label: "Championship" });

    expect([plain(checked.error), checked.problem]).toEqual([
      "The round ends Sat, Dec 19 at 10:59 PM CST. Pick an earlier time.",
      "After the round ends"
    ]);
  });

  it("shows Just the day on the agreement's New York day, and a time on the viewer's", () => {
    const saved: AgreedPick = { leagueDay: "2026-12-16", time: "23:30", viewerDay: "2026-12-15" };

    expect(pickedDay(saved)).toBe("2026-12-15");
    expect(pickedDay({ ...saved, time: "" })).toBe("2026-12-16");
  });
});
