// Exact moments (UTC timestamps) show in the viewer's timezone with its short name: EST, PDT, or GMT+1
// where a zone has no US name. These formatters are built per call so they follow the current zone.

// Match times and deadlines: "Sat, Dec 5, 9:00 PM EST".
export function formatMatchTime(value: string | Date): string {
  return formatMoment(value, { day: "numeric", hour: "numeric", minute: "2-digit", month: "short", weekday: "short" });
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
    : new Intl.DateTimeFormat("en-US", { day: "numeric", month: "short", year: "numeric" }).format(timestamp);
}

// The viewer's zone name at that moment, such as "EST" or "EDT".
export function timeZoneName(value: Date): string {
  return (
    new Intl.DateTimeFormat("en-US", { timeZoneName: "short" })
      .formatToParts(value)
      .find((part) => part.type === "timeZoneName")?.value ?? ""
  );
}

function formatMoment(value: string | Date, options: Intl.DateTimeFormatOptions): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value);
  }
  return new Intl.DateTimeFormat("en-US", { ...options, timeZoneName: "short" }).format(date);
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

// Full: "Sat, Jun 6, 2026".
export function formatDate(value: string): string {
  return formatCalendarDate(value, FULL_DATE);
}

// Compact, where space is tight: "Jun 6".
export function formatShortDate(value: string): string {
  return formatCalendarDate(value, SHORT_DATE);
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

// The moment a league date and wall-clock time ("23:59") happen in New York, as the server's ZoneInfo counts it.
export function leagueTime(date: string, time: string): Date {
  const wallClock = Date.parse(`${date}T${time}:00Z`);
  if (Number.isNaN(wallClock)) {
    return new Date(Number.NaN);
  }
  // Read New York's offset at a first guess, then again at the answer, so a daylight-saving change between the two is caught.
  const firstGuess = wallClock - leagueOffsetMs(wallClock);
  return new Date(wallClock - leagueOffsetMs(firstGuess));
}

const LEAGUE_WALL_CLOCK = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  hour: "numeric",
  hourCycle: "h23",
  minute: "numeric",
  month: "numeric",
  timeZone: LEAGUE_TIMEZONE,
  year: "numeric"
});

// How far New York's wall clock is from UTC at a moment: -5 hours in winter, -4 in summer.
function leagueOffsetMs(moment: number): number {
  const parts = Object.fromEntries(
    LEAGUE_WALL_CLOCK.formatToParts(moment).map((part) => [part.type, Number(part.value)])
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute) - moment;
}
