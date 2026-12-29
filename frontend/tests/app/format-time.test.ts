import { describe, expect, it } from "vitest";

import {
  addDays,
  agreedMatchStart,
  clockIn,
  formatAgreedMatchTime,
  formatDate,
  formatDateRange,
  formatLocalDate,
  formatOptionalDate,
  formatLogTime,
  formatMatchMoment,
  formatMatchTime,
  formatNearbyDate,
  formatRelativeTime,
  formatShortDate,
  formatShortRange,
  leagueTime,
  setViewerTimeZone,
  timeZoneLabel,
  timeZoneName,
  viewerTime,
  viewerWallClock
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

// Every page shows an unset date and a date range the same way (#461).
describe("optional dates and date ranges", () => {
  it("shows an unset date as Not set, or the page's own word", () => {
    expect(formatOptionalDate("2026-06-06")).toBe("Sat, Jun 6, 2026");
    expect(formatOptionalDate(null)).toBe("Not set");
    expect(formatOptionalDate(null, "TBD")).toBe("TBD");
  });

  it("joins a range with to", () => {
    expect(formatDateRange("2026-06-06", "2026-08-29")).toBe("Sat, Jun 6, 2026 to Sat, Aug 29, 2026");
    expect(formatDateRange(null, "2026-08-29")).toBe("Not set to Sat, Aug 29, 2026");
    expect(formatDateRange("2026-09-05", null, "TBD")).toBe("Sat, Sep 5, 2026 to TBD");
  });

  it("writes a short range with a dash, a start alone as From, and nothing without a start", () => {
    expect(formatShortRange("2026-06-06", "2026-08-29")).toBe("Jun 6 – Aug 29");
    expect(formatShortRange("2026-06-06", null)).toBe("From Jun 6");
    expect(formatShortRange(null, "2026-08-29")).toBeNull();
  });
});

// The playoff page writes a moment's day without its weekday (#746).
describe("formatMatchMoment", () => {
  it.each([
    ["date", "Dec 5"],
    ["dateTime", "Dec 5, 9:00 PM"],
    ["day", "Sat, Dec 5"],
    ["dayTime", "Sat, Dec 5, 9:00 PM"],
    ["time", "9:00 PM"],
    ["weekdayTime", "Sat, 9:00 PM"]
  ] as const)("writes a moment's %s as %s", (parts, text) => {
    expect(plain(formatMatchMoment(WINTER, parts))).toBe(text);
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

// A match agreed for a date without a time reads as the date alone, and starts at 12:00 AM New York (D-155).
describe("agreed match times", () => {
  it("shows an agreed time as a match time, and a date without a time as the date alone", () => {
    expect(plain(formatAgreedMatchTime({ agreedMatchDate: "2026-06-06", agreedMatchTimeAt: SUMMER }) ?? "")).toBe(
      "Sat, Jun 6, 3:00 PM EDT"
    );
    expect(formatAgreedMatchTime({ agreedMatchDate: "2026-12-09", agreedMatchTimeAt: null })).toBe("Wed, Dec 9");
    expect(formatAgreedMatchTime({ agreedMatchDate: null, agreedMatchTimeAt: null })).toBeNull();
  });

  // The Season page's match rows put a dot between the day and the time, as its mockup (#785); other pages keep the comma.
  it("puts a page's own separator between the day and the time, and leaves a date alone", () => {
    expect(plain(formatMatchTime(WINTER, " · "))).toBe("Sat, Dec 5 · 9:00 PM EST");
    expect(plain(formatAgreedMatchTime({ agreedMatchDate: "2026-06-06", agreedMatchTimeAt: SUMMER }, " · ") ?? "")).toBe(
      "Sat, Jun 6 · 3:00 PM EDT"
    );
    expect(formatAgreedMatchTime({ agreedMatchDate: "2026-12-09", agreedMatchTimeAt: null }, " · ")).toBe("Wed, Dec 9");
    expect(plain(formatMatchTime(WINTER))).toBe("Sat, Dec 5, 9:00 PM EST");
    expect(formatMatchTime("not a time", " · ")).toBe("not a time");
  });

  it.each(["America/New_York", "America/Los_Angeles", "Asia/Tokyo"])("keeps a date agreed without a time on its day in %s", (zone) => {
    switchTimeZone(zone);
    expect(formatAgreedMatchTime({ agreedMatchDate: "2026-12-09", agreedMatchTimeAt: null })).toBe("Wed, Dec 9");
  });

  it("starts at the agreed time, or at 12:00 AM New York on a date agreed without one", () => {
    expect(agreedMatchStart({ agreedMatchDate: "2026-06-06", agreedMatchTimeAt: SUMMER })?.toISOString()).toBe(
      "2026-06-06T19:00:00.000Z"
    );
    expect(agreedMatchStart({ agreedMatchDate: "2026-12-09", agreedMatchTimeAt: null })?.toISOString()).toBe(
      "2026-12-09T05:00:00.000Z"
    );
    expect(agreedMatchStart({ agreedMatchDate: null, agreedMatchTimeAt: null })).toBeNull();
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

// Home's notification times, short as the home mockup's "2h", "Sat" (#791, AID-714).
describe("formatRelativeTime", () => {
  // Tue, Dec 15, 2026, 12:00 PM EST.
  const now = Date.parse("2026-12-15T17:00:00Z");

  it.each([
    ["the same moment", "2026-12-15T17:00:00Z", "now"],
    ["less than a minute ago", "2026-12-15T16:59:30Z", "now"],
    ["a moment the clock puts ahead of now", "2026-12-15T17:05:00Z", "now"],
    ["minutes ago", "2026-12-15T16:15:00Z", "45m"],
    ["just under an hour ago", "2026-12-15T16:00:01Z", "59m"],
    ["an hour ago", "2026-12-15T16:00:00Z", "1h"],
    ["hours ago, yesterday in New York", "2026-12-14T19:00:00Z", "22h"],
    ["a day ago", "2026-12-14T17:00:00Z", "Mon"],
    ["three days ago", "2026-12-12T15:00:00Z", "Sat"],
    ["just under a week ago", "2026-12-08T17:00:01Z", "Tue"],
    ["a week ago", "2026-12-08T17:00:00Z", "Dec 8"],
    ["last year", "2025-12-17T17:00:00Z", "Dec 17, 2025"]
  ])("shows %s as %s", (_when, value, text) => {
    expect(formatRelativeTime(value, now)).toBe(text);
  });

  it("names the day and the year in the viewer's zone", () => {
    // 9 PM EST on Thu, Dec 31, 2026 is already Fri, Jan 1, 2027 in Tokyo.
    const newYear = Date.parse("2027-01-08T12:00:00Z");
    expect(formatRelativeTime("2027-01-01T02:00:00Z", newYear)).toBe("Dec 31, 2026");

    switchTimeZone("Asia/Tokyo");
    expect(formatRelativeTime("2027-01-01T02:00:00Z", newYear)).toBe("Jan 1");
    expect(formatRelativeTime("2026-12-12T15:00:00Z", now)).toBe("Sun");
  });

  it("shows Unknown for text it cannot read as a time", () => {
    expect(formatRelativeTime("not a time", now)).toBe("Unknown");
  });
});

// Home's season start, "Starts Sun, Jan 31": the year only for a date more than 11 months away (#791, AID-715).
describe("formatNearbyDate", () => {
  it.each([
    ["next month", "2027-01-31", "Sun, Jan 31"],
    ["11 months away", "2027-11-15", "Mon, Nov 15"],
    ["more than 11 months away", "2027-11-16", "Tue, Nov 16, 2027"],
    ["11 months ago", "2026-01-15", "Thu, Jan 15"],
    ["more than 11 months ago", "2026-01-14", "Wed, Jan 14, 2026"]
  ])("shows a date %s as %s", (_when, value, text) => {
    expect(formatNearbyDate(value, "2026-12-15")).toBe(text);
  });

  // 11 months from a month's last days lands in a shorter month: the bound is that month's last day, not a day that
  // runs over into the next month (Feb 31 is not Mar 3).
  it.each([
    ["Mar 31", "2026-03-31", "2027-02-28", "Sun, Feb 28"],
    ["Mar 31", "2026-03-31", "2027-03-01", "Mon, Mar 1, 2027"],
    ["Jan 31", "2026-01-31", "2025-02-27", "Thu, Feb 27, 2025"],
    ["Jan 31", "2026-01-31", "2025-02-28", "Fri, Feb 28"],
    ["Jan 31", "2026-01-31", "2025-03-01", "Sat, Mar 1"]
  ])("ends 11 months from %s on a shorter month's last day: on %s, %s shows as %s", (_from, today, value, text) => {
    expect(formatNearbyDate(value, today)).toBe(text);
  });

  it("returns text it cannot read as a date unchanged", () => {
    expect(formatNearbyDate("someday", "2026-12-15")).toBe("someday");
  });
});

describe("timeZoneName", () => {
  it("names the zone a moment falls in", () => {
    expect(timeZoneName(new Date(WINTER))).toBe("EST");
    expect(timeZoneName(new Date(SUMMER))).toBe("EDT");
  });
});

// The match time picker shows the other player's clock beside the viewer's (#795).
describe("another player's clock", () => {
  // 8:00 PM in Chicago on Tue, Dec 15.
  const MOMENT = new Date("2026-12-16T02:00:00Z");

  it.each([
    { theirs: "America/New_York", viewer: "America/Chicago", hour: "9 ET", time: "9:00 PM", zone: "EST" },
    // Another half of the day names it, and another day names its weekday.
    { theirs: "Asia/Tokyo", viewer: "America/Chicago", hour: "11 AM GMT+9", time: "11:00 AM Wed", zone: "GMT+9" },
    { theirs: "Asia/Kolkata", viewer: "America/Chicago", hour: "7:30 AM GMT+5:30", time: "7:30 AM Wed", zone: "GMT+5:30" },
    { theirs: "America/Phoenix", viewer: "America/Chicago", hour: "7 MST", time: "7:00 PM", zone: "MST" },
    { theirs: "America/New_York", viewer: "America/Los_Angeles", hour: "9 ET", time: "9:00 PM", zone: "EST" }
  ])("reads $time $zone in $theirs for a viewer in $viewer", ({ hour, theirs, time, viewer, zone }) => {
    setViewerTimeZone(viewer);

    const clock = clockIn(MOMENT, theirs);

    expect({ hour: plain(clock.hour), isSame: clock.isSame, time: plain(clock.time), zone: clock.zone }).toEqual({
      hour,
      isSame: false,
      time,
      zone
    });
  });

  it("says when their clock and zone are the viewer's own", () => {
    setViewerTimeZone("America/Chicago");
    expect(clockIn(MOMENT, "America/Menominee").isSame).toBe(true);

    // The same hour under another zone name is still worth naming.
    setViewerTimeZone("America/Phoenix");
    expect(clockIn(new Date(SUMMER), "America/Los_Angeles").isSame).toBe(false);
  });

  it("names a zone in words and letters", () => {
    expect(timeZoneLabel(MOMENT, "America/New_York")).toBe("Eastern (EST)");
    expect(timeZoneLabel(new Date(SUMMER), "America/New_York")).toBe("Eastern (EDT)");
    expect(timeZoneLabel(MOMENT, "America/Chicago")).toBe("Central (CST)");
    expect(timeZoneLabel(MOMENT, "Asia/Tokyo")).toBe("Japan (GMT+9)");
    expect(timeZoneLabel(MOMENT, "UTC")).toBe("Coordinated Universal (UTC)");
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

// tests/setup.ts clears the profile zone after every test.
describe("the profile timezone", () => {
  it("shows moments, zone names and local dates in the profile zone, not the browser's", () => {
    setViewerTimeZone("America/Los_Angeles");

    expect(plain(formatMatchTime(WINTER))).toBe("Sat, Dec 5, 6:00 PM PST");
    expect(plain(formatLogTime(SUMMER))).toBe("Jun 6, 2026, 12:00 PM PDT");
    expect(timeZoneName(new Date(WINTER))).toBe("PST");

    setViewerTimeZone("Asia/Tokyo");
    expect(formatLocalDate(WINTER)).toBe("Dec 6, 2026");
  });

  it("shows a New York deadline in the profile zone; the deadline itself stays New York's", () => {
    setViewerTimeZone("America/Los_Angeles");

    expect(plain(formatMatchTime(leagueTime("2026-12-11", "23:59")))).toBe("Fri, Dec 11, 8:59 PM PST");
    expect(leagueTime("2026-11-06", "23:59").toISOString()).toBe("2026-11-07T04:59:00.000Z");
  });

  it("leaves calendar dates on the same day", () => {
    setViewerTimeZone("Asia/Tokyo");

    expect(formatDate("2026-06-06")).toBe("Sat, Jun 6, 2026");
    expect(formatShortDate("2026-06-06")).toBe("Jun 6");
  });

  it("goes back to the browser's zone when cleared, or for a zone the browser does not know", () => {
    setViewerTimeZone("America/Los_Angeles");
    setViewerTimeZone(null);
    expect(plain(formatMatchTime(WINTER))).toBe("Sat, Dec 5, 9:00 PM EST");

    setViewerTimeZone("Mars/Olympus_Mons");
    expect(plain(formatMatchTime(WINTER))).toBe("Sat, Dec 5, 9:00 PM EST");
  });

  it("round-trips a datetime-local value through the profile zone, across daylight saving", () => {
    setViewerTimeZone("America/Los_Angeles");

    expect(viewerWallClock("2026-06-08T02:30:00Z")).toBe("2026-06-07T19:30");
    expect(viewerTime("2026-06-07T19:30").toISOString()).toBe("2026-06-08T02:30:00.000Z");
    // Daylight saving ends at 2:00 AM on Sunday, Nov 1, 2026: noon that day is PST.
    expect(viewerTime("2026-11-01T12:00").toISOString()).toBe("2026-11-01T20:00:00.000Z");
    expect(viewerWallClock("2026-11-01T20:00:00Z")).toBe("2026-11-01T12:00");
  });

  it("uses the browser's zone for the wall clock with no profile zone", () => {
    switchTimeZone("Europe/Berlin");

    expect(viewerWallClock("2026-12-06T02:00:00Z")).toBe("2026-12-06T03:00");
    expect(viewerTime("2026-12-06T03:00").toISOString()).toBe("2026-12-06T02:00:00.000Z");
  });

  it("gives an empty value or an invalid time, not an error, for text it cannot read", () => {
    expect(viewerWallClock("not a time")).toBe("");
    expect(Number.isNaN(viewerTime("").getTime())).toBe(true);
  });
});

describe("daylight-saving folds and gaps", () => {
  it("shows both Berlin occurrences of the repeated 02:30, and reads an entered 02:30 as the earlier one", () => {
    // Clocks fall back from 03:00 CEST to 02:00 CET on Sunday, Oct 31, 2027.
    setViewerTimeZone("Europe/Berlin");

    expect(viewerWallClock("2027-10-31T00:30:00Z")).toBe("2027-10-31T02:30");
    expect(viewerWallClock("2027-10-31T01:30:00Z")).toBe("2027-10-31T02:30");
    expect(viewerTime("2027-10-31T02:30").toISOString()).toBe("2027-10-31T00:30:00.000Z");
  });

  it("reads New York's repeated 01:30 as the earlier one, in EDT", () => {
    // Clocks fall back from 02:00 EDT to 01:00 EST on Sunday, Nov 7, 2027.
    const moment = viewerTime("2027-11-07T01:30");

    expect(moment.toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(timeZoneName(moment)).toBe("EDT");
  });

  it("gives an invalid time for an hour the clocks skip", () => {
    // Clocks spring forward from 02:00 EST to 03:00 EDT on Sunday, Mar 14, 2027.
    expect(Number.isNaN(viewerTime("2027-03-14T02:30").getTime())).toBe(true);

    setViewerTimeZone("Europe/Berlin");
    expect(Number.isNaN(viewerTime("2027-03-28T02:30").getTime())).toBe(true);
  });

  it.each([
    ["America/New_York", "2027-11-07T00:59", "2027-11-07T04:59:00.000Z"],
    ["America/New_York", "2027-11-07T02:00", "2027-11-07T07:00:00.000Z"],
    ["America/New_York", "2027-03-14T01:59", "2027-03-14T06:59:00.000Z"],
    ["America/New_York", "2027-03-14T03:00", "2027-03-14T07:00:00.000Z"],
    ["Europe/Berlin", "2027-10-31T03:00", "2027-10-31T02:00:00.000Z"],
    ["Asia/Tokyo", "2027-10-31T02:30", "2027-10-30T17:30:00.000Z"]
  ])("round-trips an ordinary %s time next to the changes, %s", (zone, wallClock, moment) => {
    setViewerTimeZone(zone);

    expect(viewerTime(wallClock).toISOString()).toBe(moment);
    expect(viewerWallClock(moment)).toBe(wallClock);
  });
});
