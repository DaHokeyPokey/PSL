import { AlertCircle, CheckCircle2 } from "lucide-react";
import { type ReactNode, type Ref, useId, useState } from "react";

import type { ScheduleMatch } from "../../api/seasons";
import {
  clockIn,
  formatDayName,
  formatMatchDate,
  formatMatchMoment,
  timeZoneName,
  viewerTime,
  viewerWallClock
} from "../../app/formatTime";
import { appDate } from "../../app/sandboxClock";
import { useIsPhone } from "../../components/useIsPhone";
import type { MatchRound } from "../results/ResultsViews";
import {
  type AgreedPick,
  type OtherPlayer,
  checkPick,
  dayMoment,
  describeAgreed,
  describeEntryOpening,
  formatWallClock,
  knownZones,
  offeredDays,
  othersTimes,
  pickedDay,
  savedPick
} from "./agreedTime";

// The page's agreed-time form (#737): a player, or an admin, picks the match time with it.
export interface AgreedTimeForm {
  error: string | null;
  // The pick differs from the saved agreement.
  isDirty: boolean;
  isClearing: boolean;
  isSaving: boolean;
  onClear: () => void;
  // A result fixed the time (#737): puts the saved day and time back and closes a save or clear still to confirm.
  onFixed: () => void;
  onPick: (pick: { day?: string; time?: string | null }) => void;
  // Puts the saved day and time back, when the picker closes unsaved.
  onReset: () => void;
  // Takes the other players, whose times the confirm step names too (#795).
  onSave: (others: OtherPlayer[]) => void;
  pick: AgreedPick;
}

const QUICK_TIMES = ["18:00", "19:00", "20:00", "21:00"];

// One-tap days and times with a summary of what gets saved (#795). The days and the times are each one radio group, so
// the arrow keys move through them.
export function MatchTimePicker({
  canClear,
  canSend,
  form,
  match,
  onCancel,
  others,
  round
}: {
  canClear: boolean;
  // Typing never sends: false until a read showed no result fixing a saved time (#780).
  canSend: boolean;
  form: AgreedTimeForm;
  match: ScheduleMatch;
  // Puts the saved time's card back; without it there is none, so no Cancel.
  onCancel?: () => void;
  others: OtherPlayer[];
  round: MatchRound;
}) {
  const id = useId();
  const isPhone = useIsPhone();
  const { pick } = form;
  // Other time… stays picked while its field is empty, or holds a time that is also a button's.
  const [isOther, setIsOther] = useState(false);
  const isOtherPicked = isOther || Boolean(pick.time && !QUICK_TIMES.includes(pick.time));
  const day = pickedDay(pick);
  const days = offeredDays(round, [savedPick(match).viewerDay, day], isOtherPicked);
  const today = viewerWallClock(appDate().toISOString()).slice(0, 10);
  const checked = checkPick(pick, match.agreedMatchTimeAt, round);
  const error = form.error ?? checked.error;
  const isBusy = form.isSaving || form.isClearing;
  const canSave = canSend && !isBusy && checked.problem === null;
  // Zones are named for the picked day, else the round's first (EST or EDT).
  const zoneDay = day || round.firstDay;
  const zoneMoment = checked.moment ?? (zoneDay ? dayMoment(zoneDay) : appDate());
  const theirTimes = checked.moment && !checked.problem ? othersTimes(checked.moment, others, { withZone: true }).join(" · ") : "";
  const theirTypedTimes =
    checked.moment && !checked.problem && !isPhone ? othersTimes(checked.moment, others, { withZone: false }).join(" · ") : "";
  const title = !day
    ? "Pick a day"
    : pick.time === null
      ? formatMatchDate(day)
      : pick.time && !checked.moment
        ? `${formatMatchDate(day)} at ${formatWallClock(pick.time)}`
        : describeAgreed(checked.moment, day);
  // A phone's summary is two lines for a time, as its lead says when entry opens.
  const note = checked.problem ?? (isPhone && checked.moment ? null : describeEntryOpening(checked.moment, day));

  function pickDay(value: string) {
    // A day with no time picked yet is Just the day, as today's date alone.
    form.onPick(pick.time === null && !isOther ? { day: value, time: "" } : { day: value });
  }

  // The opponent's hour beside a time button, "9 ET"; two other players would need two, so the summary names those.
  function theirHour(time: string): string | null {
    const [known] = others.length === 1 ? knownZones(others) : [];
    const moment = viewerTime(`${zoneDay}T${time}`);
    if (!known || Number.isNaN(moment.getTime())) {
      return null;
    }
    const clock = clockIn(moment, known.timeZone);
    return clock.isSame ? null : clock.hour;
  }

  function timeOption(value: string, label: ReactNode, isPicked: boolean, onPick: () => void, isSoft = false) {
    return (
      <label className={`psl-match-time-option${isSoft ? " is-soft" : ""}${isPicked ? " is-picked" : ""}`} key={value}>
        <input checked={isPicked} name={`${id}-time`} onChange={onPick} type="radio" value={value} />
        {label}
      </label>
    );
  }

  function pickTime(value: string) {
    setIsOther(false);
    form.onPick({ time: value });
  }

  return (
    <form
      className="psl-match-picker"
      // The field's steps are 15 minutes, but any typed minute is a time.
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (canSave) {
          form.onSave(others);
        }
      }}
    >
      <div>
        <div className="psl-match-pick-label">
          <b>Day</b>
          <span id={`${id}-round`}>{round.label}</span>
        </div>
        {days.length > 0 ? (
          <div aria-describedby={`${id}-round`} aria-label="Day" className="psl-match-days" role="radiogroup">
            {days.map((value, index) => {
              const [weekday, month, number] = formatMatchDate(value).split(/,? /);
              const isToday = value === today;
              return (
                <label
                  className={`psl-match-day${value === day ? " is-picked" : ""}${value < today ? " is-past" : ""}`}
                  key={value}
                >
                  <input
                    aria-current={isToday ? "date" : undefined}
                    aria-label={formatDayName(value)}
                    // Change time opens it in place of its own button, so focus moves in.
                    autoFocus={Boolean(onCancel) && (day ? value === day : index === 0)}
                    checked={value === day}
                    name={`${id}-day`}
                    onChange={() => pickDay(value)}
                    type="radio"
                    value={value}
                  />
                  {isToday ? <span className="psl-match-today">TODAY</span> : null}
                  {weekday}
                  <b>{number}</b>
                  <span className="psl-match-day-month">{month}</span>
                </label>
              );
            })}
          </div>
        ) : (
          // A round with no dates has no week to offer, so its day is typed.
          <input
            aria-label="Day"
            className="input psl-match-other-day"
            onChange={(event) => pickDay(event.target.value)}
            type="date"
            value={day}
          />
        )}
      </div>
      <div>
        <div className="psl-match-pick-label">
          <b>Time</b>
          <span id={`${id}-zone`}>your time, {timeZoneName(zoneMoment)}</span>
        </div>
        <div aria-describedby={`${id}-zone`} aria-label="Time" className="psl-match-times" role="radiogroup">
          {timeOption("day", "Just the day", pick.time === "" && !isOther, () => pickTime(""), true)}
          {QUICK_TIMES.map((time) => {
            const hour = theirHour(time);
            return timeOption(
              time,
              <>
                {formatWallClock(time)}
                {hour ? <small>{` ${hour}`}</small> : null}
              </>,
              pick.time === time && !isOther,
              () => pickTime(time)
            );
          })}
          {timeOption(
            "other",
            "Other time…",
            isOtherPicked,
            () => {
              setIsOther(true);
              // The field starts from the time picked before it.
              form.onPick({ time: pick.time || null });
            },
            true
          )}
        </div>
        {isOtherPicked ? (
          <div className="psl-match-other">
            <input
              aria-describedby={error ? `${id}-zone ${id}-error` : `${id}-zone`}
              aria-invalid={Boolean(error)}
              aria-label="Other time"
              autoFocus={isOther}
              className="input psl-match-other-time"
              onChange={(event) => {
                setIsOther(true);
                form.onPick({ time: event.target.value || null });
              }}
              step={900}
              type="time"
              value={pick.time ?? ""}
            />
            {theirTypedTimes ? <span className="psl-match-hint">{`That's ${theirTypedTimes}`}</span> : null}
          </div>
        ) : null}
      </div>
      {error ? (
        <p className="psl-match-pick-error" id={`${id}-error`} role="alert">
          <AlertCircle aria-hidden="true" size={15} />
          <span>{error}</span>
        </p>
      ) : null}
      <div className={`psl-match-summary${day ? "" : " is-empty"}`}>
        <div aria-live="polite" className="psl-match-when" id={`${id}-summary`}>
          <b>{title}</b>
          {theirTimes ? <span className="is-theirs">{isPhone ? theirTimes : `That's ${theirTimes}`}</span> : null}
          {note ? <span>{note}</span> : null}
        </div>
        <div className="psl-match-actions">
          <button aria-describedby={`${id}-summary`} className="button is-primary" disabled={!canSave} type="submit">
            <CheckCircle2 aria-hidden="true" size={17} />
            <span>{form.isSaving ? "Saving agreed time" : "Save agreed time"}</span>
          </button>
          {onCancel ? (
            <button className="button is-ghost" disabled={isBusy} onClick={onCancel} type="button">
              Cancel
            </button>
          ) : null}
          {canClear ? <ClearTimeButton canSend={canSend} form={form} /> : null}
        </div>
      </div>
      {canSend ? null : <p className="psl-match-hint">You can save it once the result loads.</p>}
    </form>
  );
}

function ClearTimeButton({ canSend, form }: { canSend: boolean; form: AgreedTimeForm }) {
  return (
    <button
      className="button is-ghost"
      disabled={form.isSaving || form.isClearing || !canSend}
      onClick={form.onClear}
      type="button"
    >
      {form.isClearing ? "Clearing time" : "Clear time"}
    </button>
  );
}

// The Match time panel as a card (#795): the agreed time in the viewer's zone first, then what this viewer may know and do.
// An admin picks the time in it.
export function AgreedTimeCard({
  canSend,
  changeRef,
  form,
  hints,
  inCatchUp,
  match,
  notice,
  onChange,
  picker,
  round
}: {
  canSend: boolean;
  changeRef: Ref<HTMLButtonElement>;
  // Set for those who may change the time now.
  form: AgreedTimeForm | null;
  // Under the time; the other player's time reads in the text color.
  hints: Array<{ isTheirs?: boolean; text: string }>;
  // The server notifies nobody of a time set while the season catches up.
  inCatchUp: boolean;
  match: ScheduleMatch;
  notice: string | null;
  onChange: () => void;
  picker: ReactNode;
  round: MatchRound;
}) {
  const isPhone = useIsPhone();
  const moment = match.agreedMatchTimeAt ? new Date(match.agreedMatchTimeAt) : null;
  const isAgreed = moment !== null || match.agreedMatchDate !== null;
  return (
    <section aria-labelledby="match-time-heading" className="box psl-match-panel">
      <div className="psl-match-panel-head">
        <h2 className="psl-season-panel-title" id="match-time-heading">
          Match time
        </h2>
        <span className={`psl-season-status is-on-phones ${isAgreed ? "is-done" : "is-wait"}`}>{isAgreed ? "Agreed" : "Not set"}</span>
      </div>
      {picker ? (
        <div className="psl-match-body">
          {picker}
          <span className="psl-match-hint">
            {`Admins can set the time for both players${inCatchUp ? "" : "; both get a notification"}.`}
          </span>
        </div>
      ) : (
        <div className="psl-match-agreed">
          <div className="psl-match-when">
            <b>{isAgreed ? describeAgreed(moment, match.agreedMatchDate ?? "") : "Not set"}</b>
            {hints.map(({ isTheirs, text }) => (
              <span className={isTheirs ? "is-theirs" : undefined} key={text}>
                {text}
              </span>
            ))}
          </div>
          {form ? (
            <div className="psl-match-actions">
              <button className="button" onClick={onChange} ref={changeRef} type="button">
                {isAgreed ? "Change time" : "Set the time"}
              </button>
              {isAgreed ? <ClearTimeButton canSend={canSend} form={form} /> : null}
            </div>
          ) : null}
        </div>
      )}
      {/* A phone's band gives the week's line to the agreed time, so the card says when the match must be played by. */}
      {isPhone && isAgreed && round.endsAt ? (
        <dl className="psl-match-facts">
          <div>
            <dt>{round.isPlayoff ? "Round ends" : "Week ends"}</dt>
            <dd>{formatMatchMoment(round.endsAt, "dayTime")}</dd>
          </div>
        </dl>
      ) : null}
      {notice ? (
        <p className="psl-match-inline is-error" role="alert">
          <AlertCircle aria-hidden="true" size={16} />
          <span>{notice}</span>
        </p>
      ) : null}
    </section>
  );
}
