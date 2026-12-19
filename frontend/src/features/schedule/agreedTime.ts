import type { ScheduleMatch } from "../../api/seasons";
import {
  addDays,
  clockIn,
  formatMatchDate,
  formatMatchMoment,
  formatMatchTime,
  isSupportedTimeZone,
  leagueDaysSpan,
  leagueTime,
  timeZoneLabel,
  timeZoneName,
  viewerTime,
  viewerWallClock
} from "../../app/formatTime";
import { appDate, appNow } from "../../app/sandboxClock";
import type { MatchRound } from "../results/ResultsViews";

// What the match time picker holds (#795): a day and an optional time on it (D-155).
export interface AgreedPick {
  // The day on the viewer's calendar, and the New York day a match with no time gets. They differ only for a saved time
  // that falls on another day in New York, until the player picks a day: Just the day then keeps the agreement's New York
  // date, which locks the Weekly Add.
  leagueDay: string;
  viewerDay: string;
  // "20:00" in the viewer's zone; "" for Just the day; null while none is picked or Other time… is still empty.
  time: string | null;
}

// A player whose clock shows beside the viewer's. The zone is their profile's: null when they saved none, undefined while
// it is unknown.
export interface OtherPlayer {
  name: string;
  timeZone: string | null | undefined;
}

export const NO_PICK: AgreedPick = { leagueDay: "", time: null, viewerDay: "" };

// The match's agreement as the picker shows it.
export function savedPick(match: ScheduleMatch | null): AgreedPick {
  if (match?.agreedMatchTimeAt) {
    const [viewerDay, time] = viewerWallClock(match.agreedMatchTimeAt).split("T");
    return { leagueDay: match.agreedMatchDate ?? viewerDay, time, viewerDay };
  }
  const day = match?.agreedMatchDate;
  return day ? { leagueDay: day, time: "", viewerDay: day } : NO_PICK;
}

export function pickedDay({ leagueDay, time, viewerDay }: AgreedPick): string {
  return time === "" ? leagueDay : viewerDay;
}

// The least of the week a day outside its seven needs to get a button beside the quick times; with less, none of those
// fits on it.
const EXTRA_DAY_MS = 3 * 60 * 60 * 1000;

// The days the picker offers: the round's seven, and the viewer's day before or after them when at least three hours of the
// New York week fall on it (Pacific and west, Europe and east), so no evening of it is out of reach (#780). Any part of
// the week is enough for Other time…, which can pick it. A saved or picked day always shows. None for a round with no dates.
export function offeredDays({ firstDay, lastDay }: MatchRound, shownDays: string[], isOtherTime = false): string[] {
  if (!firstDay || !lastDay) {
    return [];
  }
  const [start, end] = leagueDaysSpan(firstDay, lastDay);
  const viewerDay = (moment: number) => viewerWallClock(new Date(moment).toISOString()).slice(0, 10);
  const least = isOtherTime ? 1 : EXTRA_DAY_MS;
  const days = [viewerDay(start.getTime() + least - 1), viewerDay(end.getTime() - least), ...shownDays];
  for (let day = firstDay; day <= lastDay; day = addDays(day, 1)) {
    days.push(day);
  }
  return [...new Set(days)].filter(Boolean).sort();
}

// The moment a day and time mean. An unchanged time is the stored moment, which may be the second of a repeated hour; an
// hour the clocks skip gives an invalid Date.
function agreedMoment(wallClock: string, storedAt: string | null): Date {
  return storedAt && wallClock === viewerWallClock(storedAt) ? new Date(storedAt) : viewerTime(wallClock);
}

// A moment to name the viewer's zone at on a day: its midnight, or its noon where the clocks skip that (Chile, Cuba).
export function dayMoment(day: string): Date {
  const midnight = viewerTime(`${day}T00:00`);
  return Number.isNaN(midnight.getTime()) ? viewerTime(`${day}T12:00`) : midnight;
}

export interface CheckedPick {
  // What to change before it can be saved, beside the time.
  error: string | null;
  // The moment a picked time means; null for Just the day, and while there is none.
  moment: Date | null;
  // Why it can't be saved yet, in the summary; null when it can.
  problem: string | null;
}

// Whether the pick can be saved. The week is New York's (#780): a time is a moment in it, wherever the viewer is; a day
// alone is one of its days.
export function checkPick(pick: AgreedPick, storedAt: string | null, round: MatchRound): CheckedPick {
  const day = pickedDay(pick);
  const refuse = (problem: string, error: string | null = null, moment: Date | null = null) => ({ error, moment, problem });
  if (!day) {
    return refuse(pick.time === null ? "Then a time, or Just the day" : "Your time is picked");
  }
  if (pick.time === null) {
    return refuse("Enter the time, or pick Just the day");
  }
  if (!pick.time) {
    return round.firstDay && round.lastDay && (day < round.firstDay || day > round.lastDay)
      ? refuse(`Outside ${round.label}`, `That day is outside ${round.label} (${round.dates}). Pick another day.`)
      : { error: null, moment: null, problem: null };
  }
  const moment = agreedMoment(`${day}T${pick.time}`, storedAt);
  if (Number.isNaN(moment.getTime())) {
    // Named for that day's zone (#737).
    const zone = timeZoneName(dayMoment(day));
    return refuse(
      "The clocks skip this time",
      `${formatWallClock(pick.time)} doesn't exist on ${formatMatchDate(day)} in ${zone} because the clocks change. Pick another time.`
    );
  }
  if (round.firstDay && round.lastDay && round.endsAt) {
    const [start, end] = leagueDaysSpan(round.firstDay, round.lastDay);
    const span = round.isPlayoff ? "round" : "week";
    if (moment < start) {
      return refuse(
        `Before the ${span} starts`,
        `The ${span} starts ${formatMatchTime(start, " at ")}. Pick a later time.`,
        moment
      );
    }
    if (moment >= end) {
      return refuse(
        `After the ${span} ends`,
        `The ${span} ends ${formatMatchTime(round.endsAt, " at ")}. Pick an earlier time.`,
        moment
      );
    }
  }
  return { error: null, moment, problem: null };
}

// "14:30" as "2:30 PM".
export function formatWallClock(time: string): string {
  const [hours, minutes] = time.split(":").map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "AM" : "PM"}`;
}

// "Tue, Dec 15 at 8:00 PM CST", or "Wed, Dec 16, any time" for a day alone.
export function describeAgreed(moment: Date | null, day: string): string {
  return moment ? formatMatchTime(moment, " at ") : `${formatMatchDate(day)}, any time`;
}

// When result entry opens for a time, or for a day alone: at its start in New York, which can be the evening before for the
// viewer.
export function describeEntryOpening(moment: Date | null, day: string): string {
  const opensAt = moment ?? leagueTime(day, "00:00");
  if (opensAt.getTime() <= appNow()) {
    return "Result entry opens right away";
  }
  if (moment) {
    return "Result entry opens then";
  }
  const ours = viewerWallClock(opensAt.toISOString());
  const [weekday] = formatMatchDate(ours.slice(0, 10)).split(",");
  const forViewer = ours === `${day}T00:00` ? "" : ` (${formatMatchMoment(opensAt, "time")} ${weekday} for you)`;
  return `Result entry opens at the start of the day, New York time${forViewer}`;
}

// "9:00 PM for Troi", or with the zone "9:00 PM for Troi (EST)", for each player whose clock isn't the viewer's; a player
// with no known zone is left out, never guessed (D-214).
export function othersTimes(moment: Date, others: OtherPlayer[], { withZone }: { withZone: boolean }): string[] {
  return knownZones(others).flatMap(({ name, timeZone }) => {
    const clock = clockIn(moment, timeZone);
    return clock.isSame ? [] : [`${clock.time} for ${name}${withZone ? ` (${clock.zone})` : ""}`];
  });
}

// The players whose zone is known, and this browser knows it too.
export function knownZones(others: OtherPlayer[]): Array<{ name: string; timeZone: string }> {
  return others.flatMap(({ name, timeZone }) => (timeZone && isSupportedTimeZone(timeZone) ? [{ name, timeZone }] : []));
}

// The moment the match page names zones at (EST or EDT): the agreed one, else the round's start.
export function zonesMoment(match: ScheduleMatch, round: MatchRound): Date {
  if (match.agreedMatchTimeAt) {
    return new Date(match.agreedMatchTimeAt);
  }
  const day = match.agreedMatchDate ?? round.firstDay;
  return day ? leagueTime(day, "12:00") : appDate();
}

// "Data: Central (CST) · Troi: Eastern (EST)"; empty when no zone is known.
export function describeZones(others: OtherPlayer[], moment: Date): string {
  return knownZones(others)
    .map(({ name, timeZone }) => `${name}: ${timeZoneLabel(moment, timeZone)}`)
    .join(" · ");
}
