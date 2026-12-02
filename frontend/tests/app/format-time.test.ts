import { describe, expect, it } from "vitest";

import {
  addDays,
  formatDate,
  formatLocalDate,
  formatLogTime,
  formatMatchTime,
  formatShortDate,
  leagueTime,
  timeZoneName
} from "../../src/app/formatTime";
import { switchTimeZone } from "../timeZone";

// Intl puts a narrow no-break space before AM/PM; compare with plain spaces.
function plain(text: string): string {
  return text.replace(/\s/g, " ");
}

const WINTER = "2026-12-06T02:00:00Z";
const SUMMER = "2026-06-06T19:00:00Z";

describe("test timezone", () => {
  it("is pinned to New York, whatever the machine's zone", () => {
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe("America/New_York");
  });
});

describe("formatMatchTime and formatLogTime", () => {
  it("shows New York winter times as EST and summer times as EDT", () => {
    expect(plain(formatMatchTime(WINTER))).toBe("Sat, Dec 5, 9:00 PM EST");
    expect(plain(formatMatchTime(SUMMER))).toBe("Sat, Jun 6, 3:00 PM EDT");
    expect(plain(formatLogTime(WINTER))).toBe("Dec 5, 2026, 9:00 PM EST");
    expect(plain(formatLogTime(SUMMER))).toBe("Jun 6, 2026, 3:00 PM EDT");
  });

  it("shows the same moment 3 hours earlier in Los Angeles, as PST or PDT", () => {
    switchTimeZone("America/Los_Angeles");

    expect(plain(formatMatchTime(WINTER))).toBe("Sat, Dec 5, 6:00 PM PST");
    expect(plain(formatMatchTime(SUMMER))).toBe("Sat, Jun 6, 12:00 PM PDT");
    expect(plain(formatLogTime(WINTER))).toBe("Dec 5, 2026, 6:00 PM PST");
  });

  it("shows the GMT offset for a zone with no US short name", () => {
    switchTimeZone("Europe/Berlin");

    expect(plain(formatMatchTime(WINTER))).toBe("Sun, Dec 6, 3:00 AM GMT+1");
    expect(plain(formatLogTime(SUMMER))).toBe("Jun 6, 2026, 9:00 PM GMT+2");
  });

  it("never shows seconds", () => {
    expect(plain(formatMatchTime("2026-12-06T02:00:45Z"))).toBe("Sat, Dec 5, 9:00 PM EST");
    expect(plain(formatLogTime("2026-12-06T02:00:45Z"))).toBe("Dec 5, 2026, 9:00 PM EST");
  });

  it("returns text it cannot read as a time unchanged", () => {
    expect(formatMatchTime("not a time")).toBe("not a time");
    expect(formatLogTime("not a time")).toBe("not a time");
  });
});

describe("formatLocalDate", () => {
  it("shows the day a moment falls on in the viewer's zone", () => {
    expect(formatLocalDate(WINTER)).toBe("Dec 5, 2026");

    switchTimeZone("Asia/Tokyo");
    expect(formatLocalDate(WINTER)).toBe("Dec 6, 2026");
  });

  it("shows Unknown for text it cannot read as a time", () => {
    expect(formatLocalDate("not a time")).toBe("Unknown");
  });
});

describe("timeZoneName", () => {
  it("names the zone a moment falls in", () => {
    expect(timeZoneName(new Date(WINTER))).toBe("EST");
    expect(timeZoneName(new Date(SUMMER))).toBe("EDT");
  });
});

describe("formatDate and formatShortDate", () => {
  it.each(["America/New_York", "America/Los_Angeles", "UTC", "Asia/Tokyo"])(
    "shows a calendar date on the same day in %s",
    (zone) => {
      switchTimeZone(zone);

      expect(formatDate("2026-06-06")).toBe("Sat, Jun 6, 2026");
      expect(formatShortDate("2026-06-06")).toBe("Jun 6");
      expect(formatDate("2026-12-31")).toBe("Thu, Dec 31, 2026");
    }
  );

  it("returns text it cannot read as a date unchanged", () => {
    expect(formatDate("someday")).toBe("someday");
    expect(formatShortDate("someday")).toBe("someday");
  });
});

describe("league deadlines", () => {
  it("adds days across month and year ends", () => {
    expect(addDays("2026-10-31", 6)).toBe("2026-11-06");
    expect(addDays("2026-12-28", 6)).toBe("2027-01-03");
  });

  it("finds the moment a New York wall-clock time happens, across the daylight-saving change", () => {
    // Daylight saving ends on Sunday, Nov 1, 2026, inside the week of Sat, Oct 31.
    expect(leagueTime("2026-10-31", "00:00").toISOString()).toBe("2026-10-31T04:00:00.000Z");
    expect(leagueTime("2026-11-06", "23:59").toISOString()).toBe("2026-11-07T04:59:00.000Z");
    // Daylight saving starts on Sunday, Mar 8, 2026, inside the week of Sat, Mar 7.
    expect(leagueTime("2026-03-07", "00:00").toISOString()).toBe("2026-03-07T05:00:00.000Z");
    expect(leagueTime("2026-03-13", "23:59").toISOString()).toBe("2026-03-14T03:59:00.000Z");
  });

  it("gives an invalid time, not an error, for a date it cannot read", () => {
    expect(Number.isNaN(leagueTime("someday", "23:59").getTime())).toBe(true);
    expect(addDays("someday", 6)).toBe("someday");
  });

  it("shows a New York deadline in the viewer's zone", () => {
    expect(plain(formatMatchTime(leagueTime("2026-12-11", "23:59")))).toBe("Fri, Dec 11, 11:59 PM EST");

    switchTimeZone("America/Los_Angeles");
    expect(plain(formatMatchTime(leagueTime("2026-12-11", "23:59")))).toBe("Fri, Dec 11, 8:59 PM PST");
  });
});
