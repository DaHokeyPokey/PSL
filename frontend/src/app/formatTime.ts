// Exact moments (UTC timestamps) show in the viewer's timezone with its short name: EST, PDT, or GMT+1
// where a zone has no US name. These formatters are built per call so they follow the current zone.

// The signed-in user's profile timezone; undefined means the browser's own zone. AppShell sets it
// whenever the auth session changes, before the new session renders.
let viewerTimeZone: string | undefined;

export function setViewerTimeZone(timeZone: string | null): void {
  viewerTimeZone = timeZone && isSupportedTimeZone(timeZone) ? timeZone : undefined;
}

// The server checks zones against its own list; a zone this browser lacks falls back to the browser's.
export function isSupportedTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

// Match times and deadlines: "Sat, Dec 5, 9:00 PM EST". A page may put its own separator before the time, as the Season
// page's match rows do: "Sat, Dec 5 · 9:00 PM EST" (#785).
export function formatMatchTime(value: string | Date, dateTimeSeparator?: string): string {
  return formatMoment(
    value,
    { day: "numeric", hour: "numeric", minute: "2-digit", month: "short", weekday: "short" },
    dateTimeSeparator
  );
}

// Where the Match page shows less than a match time, without the zone (#792): its day, "Sat, Dec 5"; its time, "9:00 PM";
// both, "Sat, Dec 5, 9:00 PM"; or a time this week, "Sat, 9:00 PM". The playoff page leaves the weekday out too (#746):
// "Dec 5" and "Dec 5, 9:00 PM".
export function formatMatchMoment(
  value: string | Date,
  parts: "date" | "dateTime" | "day" | "dayTime" | "time" | "weekdayTime"
): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { ...options, timeZone: viewerTimeZone }).format(date);
  const time = format({ hour: "numeric", minute: "2-digit" });
  if (parts === "time") {
    return time;
  }
  const day = format(
    parts === "weekdayTime"
      ? { weekday: "short" }
      : { day: "numeric", month: "short", weekday: parts === "date" || parts === "dateTime" ? undefined : "short" }
  );
  return parts === "date" || parts === "day" ? day : `${day}, ${time}`;
}

// Logs and records: "Dec 5, 2026, 9:00 PM EST".
export function formatLogTime(value: string): string {
  return formatMoment(value, { day: "numeric", hour: "numeric", minute: "2-digit", month: "short", year: "numeric" });
}

// The day a moment falls on in the viewer's zone, "Dec 5, 2026", so 9 PM EST is not shown as the next day.
export function formatLocalDate(value: string): string {
  const timestamp = Date.parse(value);
  return Number.isNaN(timestamp)
    ? "Unknown"
    : new Intl.DateTimeFormat("en-US", {
        day: "numeric",
        month: "short",
        timeZone: viewerTimeZone,
        year: "numeric"
      }).format(timestamp);
}

// A notification's time, short as the home mockup's: "now", "45m", "2h", the weekday within a week ("Sat"), then
// "Dec 8", with the year when it isn't this year's. Days and years are the viewer's (#791, AID-714).
export function formatRelativeTime(value: string, now: number): string {
  const moment = Date.parse(value);
  if (Number.isNaN(moment)) {
    return "Unknown";
  }
  const minutes = Math.floor((now - moment) / 60_000);
  if (minutes < 1) {
    return "now";
  }
  if (minutes < 60) {
    return `${minutes}m`;
  }
  if (minutes < 24 * 60) {
    return `${Math.floor(minutes / 60)}h`;
  }
  if (now - moment < 7 * DAY_MS) {
    return new Intl.DateTimeFormat("en-US", { timeZone: viewerTimeZone, weekday: "short" }).format(moment);
  }
  const yearOf = (time: number) =>
    new Intl.DateTimeFormat("en-US", { timeZone: viewerTimeZone, year: "numeric" }).format(time);
  return new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    month: "short",
    timeZone: viewerTimeZone,
    year: yearOf(moment) === yearOf(now) ? undefined : "numeric"
  }).format(moment);
}

// The zone's name at that moment, such as "EST" or "EDT": the viewer's zone, or the one given.
export function timeZoneName(
  value: Date,
  timeZone: string | undefined = viewerTimeZone,
  style: "long" | "short" | "shortGeneric" = "short"
): string {
  return (
    new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: style })
      .formatToParts(value)
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}

// A zone in words and letters, "Eastern (EST)" (#795).
export function timeZoneLabel(value: Date, timeZone: string): string {
  const words = timeZoneName(value, timeZone, "long").replace(/( Standard| Daylight| Summer)? Time$/, "");
  return `${words} (${timeZoneName(value, timeZone)})`;
}

// A moment on another player's clock, beside the viewer's (#795): the time, "9:00 PM", or "12:00 AM Wed" when it is
// another day there; the zone, "EST"; the hour alone, "9 ET", or "11 AM GMT+9" in the other half of the day; and whether
// clock and zone are the viewer's own.
export function clockIn(value: Date, timeZone: string): { hour: string; isSame: boolean; time: string; zone: string } {
  const read = (zone: string | undefined, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat("en-US", { ...options, timeZone: zone }).format(value);
  const [theirs, ours] = [timeZone, viewerTimeZone].map((zone) => read(zone, { hour: "numeric", minute: "2-digit" }));
  const [theirDay, ourDay] = [timeZone, viewerTimeZone].map((zone) => read(zone, { weekday: "short" }));
  const zone = timeZoneName(value, timeZone);
  // "ET" where the zone has such letters; others read "Germany Time" there, so they keep "GMT+1".
  const letters = timeZoneName(value, timeZone, "shortGeneric");
  const hour = theirs.replace(":00", "").slice(0, theirs.slice(-2) === ours.slice(-2) ? -3 : undefined);
  return {
    hour: `${hour} ${/^[A-Z]{2,4}$/.test(letters) ? letters : zone}`,
    isSame: theirs === ours && theirDay === ourDay && zone === timeZoneName(value),
    time: theirDay === ourDay ? theirs : `${theirs} ${theirDay}`,
    zone
  };
}

function formatMoment(value: string | Date, options: Intl.DateTimeFormatOptions, dateTimeSeparator?: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  const format = new Intl.DateTimeFormat("en-US", { ...options, timeZone: viewerTimeZone, timeZoneName: "short" });
  if (dateTimeSeparator === undefined) {
    return format.format(date);
  }
  // The literal just before the hour is the ", " between the day and the time.
  const parts = format.formatToParts(date);
  const hour = parts.findIndex((part) => part.type === "hour");
  return parts.map((part, index) => (index === hour - 1 ? dateTimeSeparator : part.value)).join("");
}

// Calendar dates (YYYY-MM-DD) are days, not moments, so they read in UTC and never shift a day.
// Their zone never changes, so these formatters are built once.
const FULL_DATE = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
  weekday: "short",
  year: "numeric"
});
const SHORT_DATE = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", timeZone: "UTC" });
const MATCH_DATE = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", timeZone: "UTC", weekday: "short" });
const DAY_NAME = new Intl.DateTimeFormat("en-US", { day: "numeric", month: "long", timeZone: "UTC", weekday: "long" });

// Full: "Sat, Jun 6, 2026".
export function formatDate(value: string): string {
  return formatCalendarDate(value, FULL_DATE);
}

// A day in a week: "Sat, Jun 6".
export function formatMatchDate(value: string): string {
  return formatCalendarDate(value, MATCH_DATE);
}

// A day in full words, as a screen reader says it: "Tuesday, December 15".
export function formatDayName(value: string): string {
  return formatCalendarDate(value, DAY_NAME);
}

// A day in a week near today, "Sun, Jan 31"; more than 11 months from today (YYYY-MM-DD) it keeps its year,
// "Tue, Nov 16, 2027", so a far date is never ambiguous (#791, AID-715).
export function formatNearbyDate(value: string, today: string): string {
  const [year, month, day] = today.split("-").map(Number);
  // The same day that many months away, or that month's last day when it is shorter: Mar 31 + 11 months is Feb 28.
  const monthsAway = (months: number) => {
    const lastDay = new Date(Date.UTC(year, month + months, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
  };
  const isNear = value >= monthsAway(-11) && value <= monthsAway(11);
  return formatCalendarDate(value, isNear ? MATCH_DATE : FULL_DATE);
}

// Compact, where space is tight: "Jun 6".
export function formatShortDate(value: string): string {
  return formatCalendarDate(value, SHORT_DATE);
}

// The seven days of a week from its start date: "Dec 5 – Dec 11".
export function formatWeekDates(start: string | null): string {
  return formatShortRange(start, start && addDays(start, 6)) ?? "Date TBD";
}

// A date that may be unset; every page says "Not set" unless it has its own word, such as "TBD" (#461).
export function formatOptionalDate(value: string | null, unset = "Not set"): string {
  return value ? formatDate(value) : unset;
}

// "Sat, Jun 6, 2026 to Sat, Aug 29, 2026", on every page that shows a range.
export function formatDateRange(start: string | null, end: string | null, unset = "Not set"): string {
  return `${formatOptionalDate(start, unset)} to ${formatOptionalDate(end, unset)}`;
}

// "Jun 6 – Aug 29", or "From Jun 6" with no end; null with no start.
export function formatShortRange(start: string | null, end: string | null): string | null {
  if (!start) {
    return null;
  }
  return end ? `${formatShortDate(start)} – ${formatShortDate(end)}` : `From ${formatShortDate(start)}`;
}

function formatCalendarDate(value: string, format: Intl.DateTimeFormat): string {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? value : format.format(date);
}

export function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// shortcut: the server accepts only America/New_York, read season.businessTimezone if that changes.
const LEAGUE_TIMEZONE = "America/New_York";

// A match's agreement: a New York date with an optional time on it (D-155).
interface AgreedMatch {
  agreedMatchDate: string | null;
  agreedMatchTimeAt: string | null;
}

// The agreed time as a match time, or a date agreed without one as the date alone, "Wed, Dec 9"; null when neither.
export function formatAgreedMatchTime(
  { agreedMatchDate, agreedMatchTimeAt }: AgreedMatch,
  dateTimeSeparator?: string
): string | null {
  if (agreedMatchTimeAt) {
    return formatMatchTime(agreedMatchTimeAt, dateTimeSeparator);
  }
  return agreedMatchDate ? formatCalendarDate(agreedMatchDate, MATCH_DATE) : null;
}

const LEAGUE_DAY = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: LEAGUE_TIMEZONE,
  weekday: "short"
});

// The league's (New York) day a moment falls on, "Mon, Jun 15".
export function formatLeagueDay(value: Date): string {
  return LEAGUE_DAY.format(value);
}

// When the agreed match starts: its time, or 12:00 AM New York on a date agreed without one; null when neither.
export function agreedMatchStart({ agreedMatchDate, agreedMatchTimeAt }: AgreedMatch): Date | null {
  if (agreedMatchTimeAt) {
    return new Date(agreedMatchTimeAt);
  }
  return agreedMatchDate ? leagueTime(agreedMatchDate, "00:00") : null;
}

// The moment a league date and wall-clock time ("23:59") happen in New York, as the server's ZoneInfo counts it.
export function leagueTime(date: string, time: string): Date {
  return zonedTime(`${date}T${time}`, LEAGUE_TIMEZONE);
}

// The moments a run of league days spans: from 12:00 AM New York on the first day to 12:00 AM after the last,
// which it doesn't include (#780).
export function leagueDaysSpan(firstDay: string, lastDay: string): [Date, Date] {
  return [leagueTime(firstDay, "00:00"), leagueTime(addDays(lastDay, 1), "00:00")];
}

// The moment a datetime-local value ("2026-06-06T15:00") happens in the viewer's zone.
export function viewerTime(wallClock: string): Date {
  return zonedTime(wallClock, viewerTimeZone);
}

// A moment as a datetime-local value in the viewer's zone, "2026-06-06T15:00"; empty if unreadable.
export function viewerWallClock(value: string): string {
  const moment = Date.parse(value);
  return Number.isNaN(moment)
    ? ""
    : new Date(moment + offsetMs(moment, viewerTimeZone)).toISOString().slice(0, 16);
}

const DAY_MS = 24 * 60 * 60 * 1000;

// The moment a wall-clock time ("2026-06-06T15:00") happens in a zone (undefined: the browser's).
// In the hour the clocks repeat it is the earlier moment; in the hour they skip there is none (an invalid Date).
function zonedTime(wallClock: string, timeZone: string | undefined): Date {
  // Check the shape first: the browser's date parser accepts odd text such as ":00Z".
  const asUtc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wallClock) ? Date.parse(`${wallClock}:00Z`) : Number.NaN;
  if (Number.isNaN(asUtc)) {
    return new Date(Number.NaN);
  }
  // The zone's offsets a day either side are the only ones the wall-clock time can have; keep each that checks out.
  const moments = [offsetMs(asUtc - DAY_MS, timeZone), offsetMs(asUtc + DAY_MS, timeZone)]
    .map((offset) => asUtc - offset)
    .filter((moment) => asUtc - moment === offsetMs(moment, timeZone));
  return new Date(moments.length ? Math.min(...moments) : Number.NaN);
}

// How far a zone's wall clock is from UTC at a moment: New York is -5 hours in winter, -4 in summer.
function offsetMs(moment: number, timeZone: string | undefined): number {
  const wallClock = new Intl.DateTimeFormat("en-US", {
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
    minute: "numeric",
    month: "numeric",
    timeZone,
    year: "numeric"
  });
  const parts = Object.fromEntries(wallClock.formatToParts(moment).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - moment;
}
