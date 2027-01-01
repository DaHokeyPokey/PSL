import { ChevronDown, ChevronRight, Lock, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { searchSets, type SetSearchItem } from "../../api/cards";
import type { SeasonDetail, SeasonSettingsPayload, WeekDay } from "../../api/seasons";
import { todayDateString } from "../../app/sandboxClock";
import { playoffFormatSummary, playoffPlayerCount } from "../playoffs/playoffFormat";
import { numberField, SEASON_SETTING_DEFAULTS, seasonDateErrors } from "../seasons/seasonSettings";

// The season settings fields that Create a Season, Upcoming Seasons and Manage season share (#694).

export interface SetChoice {
  id: string;
  // "Foundations (FDN)", shown instead of the set's ID; never sent.
  label: string;
}

export interface SeasonSettingsForm {
  additionalSets: SetChoice[];
  businessTimezone: string;
  deckMinimumSize: string;
  includeCommissionerAsMember: boolean;
  initialPackCount: string;
  maxCopiesPerCard: string;
  participantLimit: string;
  playoffEndDate: string;
  playoffSlots: string;
  playoffStartDate: string;
  primarySet: SetChoice | null;
  seasonEndDate: string;
  seasonPackCount: string;
  seasonStartDate: string;
  secondarySeasonPackCount: string;
  weekStartDay: WeekDay;
}

// Why a saved season's fields can't change any more. A field without a reason can.
export interface SettingsLocks {
  commissioner?: string | null;
  playoffs?: string | null;
  seasonEndDate?: string | null;
  seasonStartDate?: string | null;
  sets?: string | null;
  weekStartDay?: string | null;
}

type SelectOption = string | { label: string; value: string };

export interface SettingsFieldsProps {
  form: SeasonSettingsForm;
  // A new season's fields mark what publishing needs and explain themselves.
  isNew?: boolean;
  locks?: SettingsLocks;
  onChange: (patch: Partial<SeasonSettingsForm>) => void;
  // Marks the dates and the set publishing still needs.
  showMissing?: boolean;
}

const WEEK_DAYS: WeekDay[] = ["saturday", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday"];
const CATCH_UP_START_HELP =
  "This date is in the past. The season opens in catch-up: you can build past weeks, and players can enter past results and Weekly Adds, until you finish catch-up.";
const SET_GROUP_SUFFIXES = [" Commander", " Tokens", " Promos", " Extras"];
// Not a lock: the field is off only until the published schedule's answer comes.
const CHECKING_SCHEDULE = "Checking for a published schedule…";

export function setChoice(set: { code: string; id: string; name: string }): SetChoice {
  return { id: set.id, label: `${set.name} (${set.code.toUpperCase()})` };
}

export function settingsFormFromSeason(season: SeasonDetail): SeasonSettingsForm {
  const labels = new Map(
    [season.selectedSet, ...season.additionalSelectedSets].flatMap((set) => (set ? [[set.id, setChoice(set).label]] : []))
  );
  const choice = (id: string) => ({ id, label: labels.get(id) ?? "Unknown set" });
  return {
    additionalSets: season.additionalSelectedSetIds.map(choice),
    businessTimezone: season.businessTimezone,
    deckMinimumSize: String(season.deckMinimumSize),
    includeCommissionerAsMember: season.includeCommissionerAsMember,
    initialPackCount: String(season.initialPackCount),
    maxCopiesPerCard: season.maxCopiesPerCard === null ? "" : String(season.maxCopiesPerCard),
    participantLimit: String(season.participantLimit),
    playoffEndDate: season.playoffEndDate ?? "",
    playoffSlots: String(season.playoffSlots),
    playoffStartDate: season.playoffStartDate ?? "",
    primarySet: season.selectedSetId ? choice(season.selectedSetId) : null,
    seasonEndDate: season.seasonEndDate ?? "",
    seasonPackCount: String(season.seasonPackCount),
    seasonStartDate: season.seasonStartDate ?? "",
    secondarySeasonPackCount: String(season.secondarySeasonPackCount),
    weekStartDay: season.weekStartDay
  };
}

export function settingsPayload(form: SeasonSettingsForm): SeasonSettingsPayload {
  const additionalSetIds = form.additionalSets.map((set) => set.id);
  return {
    selectedSetId: form.primarySet?.id ?? null,
    secondarySelectedSetId: additionalSetIds[0] ?? null,
    additionalSelectedSetIds: additionalSetIds,
    seasonStartDate: form.seasonStartDate || null,
    weekStartDay: form.weekStartDay,
    businessTimezone: form.businessTimezone || SEASON_SETTING_DEFAULTS.businessTimezone,
    seasonEndDate: form.seasonEndDate || null,
    playoffStartDate: form.playoffStartDate || null,
    playoffEndDate: form.playoffEndDate || null,
    playoffSlots: numberField(form.playoffSlots, SEASON_SETTING_DEFAULTS.playoffSlots),
    participantLimit: numberField(form.participantLimit, SEASON_SETTING_DEFAULTS.participantLimit),
    includeCommissionerAsMember: form.includeCommissionerAsMember,
    deckMinimumSize: numberField(form.deckMinimumSize, SEASON_SETTING_DEFAULTS.deckMinimumSize),
    initialPackCount: numberField(form.initialPackCount, SEASON_SETTING_DEFAULTS.initialPackCount, 0),
    seasonPackCount: numberField(form.seasonPackCount, SEASON_SETTING_DEFAULTS.seasonPackCount, 0),
    secondarySeasonPackCount:
      additionalSetIds.length > 0
        ? numberField(form.secondarySeasonPackCount, SEASON_SETTING_DEFAULTS.secondarySeasonPackCount, 0)
        : 0,
    maxCopiesPerCard: form.maxCopiesPerCard.trim() ? numberField(form.maxCopiesPerCard, 1) : null
  };
}

// The server's rules for a published season (_validate_settings_mutability, and the published schedule's dates). What a
// published schedule fixes stays off while hasPublishedSchedule is undefined, until its answer comes (AID-882).
export function settingsLocks(season: SeasonDetail, hasPublishedSchedule: boolean | undefined): SettingsLocks {
  if (season.status === "draft") {
    return {};
  }
  const today = todayDateString();
  const { inCatchUp, playoffStartDate, seasonEndDate, seasonStartDate } = season;
  const hasStarted = !inCatchUp && seasonStartDate !== null && today > seasonStartDate;
  const lock = (reason: string) => {
    if (hasPublishedSchedule) {
      return "Can't change once a schedule is published.";
    }
    if (hasStarted) {
      return reason;
    }
    return hasPublishedSchedule === undefined ? CHECKING_SCHEDULE : null;
  };
  return {
    commissioner: lock("Can't be changed after the season start date has passed."),
    playoffs:
      playoffStartDate !== null && today >= playoffStartDate
        ? "Playoff settings can't be changed after playoffs start."
        : null,
    seasonEndDate:
      !inCatchUp && seasonEndDate !== null && today > seasonEndDate
        ? "Regular season end date can't be changed after it has passed."
        : null,
    // Without a start date a published schedule still takes one, with its week start day.
    seasonStartDate: seasonStartDate ? lock("Season start date can't be changed after it has passed.") : null,
    sets: "Sets can't be changed after publish.",
    weekStartDay: seasonStartDate
      ? lock("Week start day can't be changed after the season start date has passed.")
      : null
  };
}

// The form fields each lock holds.
const LOCKED_FIELDS: Record<keyof SettingsLocks, (keyof SeasonSettingsForm)[]> = {
  commissioner: ["includeCommissionerAsMember"],
  playoffs: ["playoffEndDate", "playoffStartDate"],
  seasonEndDate: ["seasonEndDate"],
  seasonStartDate: ["seasonStartDate"],
  sets: ["additionalSets", "primarySet"],
  weekStartDay: ["weekStartDay"]
};

// What a save's message calls each lock's fields (AID-888).
const LOCK_NAMES: Record<keyof SettingsLocks, string> = {
  commissioner: "Include me as a member",
  playoffs: "Playoff dates",
  seasonEndDate: "Regular season end date",
  seasonStartDate: "Season start date",
  sets: "Sets",
  weekStartDay: "Week starts on"
};

// The edited fields, with their lock, under a confirmed lock or under the pending schedule check alone.
function editedLockedFields(form: SeasonSettingsForm, saved: SeasonSettingsForm, locks: SettingsLocks, isChecking: boolean) {
  return (Object.entries(LOCKED_FIELDS) as [keyof SettingsLocks, (keyof SeasonSettingsForm)[]][])
    .flatMap(([lock, fields]) => {
      const reason = locks[lock];
      return reason && (reason === CHECKING_SCHEDULE) === isChecking ? fields.map((field) => ({ field, lock })) : [];
    })
    .filter(({ field }) => JSON.stringify(form[field]) !== JSON.stringify(saved[field]));
}

// What keepLockedFieldsSaved puts back, with each lock's reason, for a save to say; "" when it puts nothing back (AID-888).
export function lockedEditsNote(form: SeasonSettingsForm, season: SeasonDetail, locks: SettingsLocks): string {
  const edited = new Set(editedLockedFields(form, settingsFormFromSeason(season), locks, false).map(({ lock }) => lock));
  return [...edited].map((lock) => `Not saved: ${LOCK_NAMES[lock]}. ${locks[lock]}`).join(" ");
}

// A field a confirmed lock holds goes back to its saved value, so the save never sends a change the server refuses;
// every other edit stays (AID-882). The pending schedule check keeps its fields' edits (AID-885). The same form when no
// locked field was edited.
export function keepLockedFieldsSaved(
  form: SeasonSettingsForm,
  season: SeasonDetail,
  locks: SettingsLocks
): SeasonSettingsForm {
  const saved = settingsFormFromSeason(season);
  const edited = editedLockedFields(form, saved, locks, false);
  return edited.length === 0 ? form : { ...form, ...Object.fromEntries(edited.map(({ field }) => [field, saved[field]])) };
}

// A field the pending schedule check holds has an edit: Save waits for the answer (AID-885).
export function waitsForScheduleCheck(form: SeasonSettingsForm, season: SeasonDetail, locks: SettingsLocks): boolean {
  return editedLockedFields(form, settingsFormFromSeason(season), locks, true).length > 0;
}

// A wrong date says why next to its field, so a refused save only moves there (#727). The server answers for a locked one.
export function focusWrongDate(form: HTMLFormElement): boolean {
  const wrongDate = form.querySelector<HTMLElement>('[type="date"][aria-invalid="true"]:enabled');
  wrongDate?.focus();
  return wrongDate !== null;
}

// A named part of a settings form: the mockup's .secth over its fields.
export function SettingsSection({
  children,
  heading: Heading = "h4",
  isFour = false,
  label
}: {
  children: ReactNode;
  heading?: "h3" | "h4" | "h5";
  // Four fields to a row instead of three.
  isFour?: boolean;
  label: string;
}) {
  return (
    <div aria-label={label} className="psl-commissioner-settings-section" role="group">
      <Heading className="psl-commissioner-subhead">{label}</Heading>
      <div className={`psl-commissioner-fields${isFour ? " is-four" : ""}`}>{children}</div>
    </div>
  );
}

// Primary deck set and Additional sets.
export function SetFields({ form, isNew = false, locks, onChange, showMissing = false }: SettingsFieldsProps) {
  if (locks?.sets) {
    const primarySet = form.primarySet?.label ?? "None";
    return (
      <>
        <SelectField
          label="Primary deck set"
          lockedReason={locks.sets}
          onChange={() => undefined}
          options={[primarySet]}
          value={primarySet}
        />
        <LockedSets label="Additional sets" reason={locks.sets} sets={form.additionalSets} />
      </>
    );
  }
  return (
    <>
      <SetPicker
        help={isNew ? "Pick one" : undefined}
        isMissing={showMissing && form.primarySet === null}
        isRequired={isNew}
        label="Primary deck set"
        mode="single"
        onChange={([primarySet = null]) => onChange({ primarySet })}
        selected={form.primarySet ? [form.primarySet] : []}
      />
      <SetPicker
        help={isNew ? "Pick any" : undefined}
        label="Additional sets"
        mode="multiple"
        onChange={(additionalSets) =>
          // Without an additional set there are no packs of one, which the server refuses.
          onChange({ additionalSets, ...(additionalSets.length === 0 ? { secondarySeasonPackCount: "0" } : {}) })
        }
        selected={form.additionalSets}
      />
    </>
  );
}

// A published season, whose set dates can't be removed (update_season_settings, #911); null for a draft or a new one.
function publishedSeason(season: SeasonDetail | undefined): SeasonDetail | null {
  return season && season.status !== "draft" ? season : null;
}

// The season's dates, its week start day and its timezone.
export function CalendarFields({
  form,
  isNew = false,
  locks = {},
  onChange,
  season,
  showMissing = false
}: SettingsFieldsProps & { season?: SeasonDetail }) {
  const errors = seasonDateErrors(form);
  const published = publishedSeason(season);
  return (
    <>
      <DateField
        help={isNew && form.seasonStartDate && form.seasonStartDate < todayDateString() ? CATCH_UP_START_HELP : undefined}
        isMissing={showMissing && !form.seasonStartDate}
        isRequired={isNew || published !== null}
        label="Season start date"
        lockedReason={locks.seasonStartDate}
        onChange={(seasonStartDate) => onChange({ seasonStartDate })}
        savedDate={published?.seasonStartDate}
        value={form.seasonStartDate}
      />
      <DateField
        error={errors.seasonEndDate}
        isMissing={showMissing && !form.seasonEndDate}
        isRequired={isNew || published !== null}
        label="Regular season end date"
        lockedReason={locks.seasonEndDate}
        onChange={(seasonEndDate) => onChange({ seasonEndDate })}
        savedDate={published?.seasonEndDate}
        value={form.seasonEndDate}
      />
      <SelectField
        help={isNew ? "The season starts on this day" : undefined}
        isRequired={isNew}
        label="Week starts on"
        lockedReason={locks.weekStartDay}
        onChange={(value) => onChange({ weekStartDay: value as WeekDay })}
        options={WEEK_DAYS.map((day) => ({ label: `${day.charAt(0).toUpperCase()}${day.slice(1)}`, value: day }))}
        value={form.weekStartDay}
      />
      <SelectField
        label="Timezone"
        onChange={(businessTimezone) => onChange({ businessTimezone })}
        options={[SEASON_SETTING_DEFAULTS.businessTimezone]}
        value={form.businessTimezone}
      />
    </>
  );
}

export function ParticipantLimitField({ form, isNew = false, onChange }: SettingsFieldsProps) {
  return (
    <SelectField
      help={isNew ? "4 to 12" : undefined}
      label="Participant limit"
      onChange={(participantLimit) => onChange({ participantLimit })}
      options={range(4, 12)}
      value={form.participantLimit}
    />
  );
}

// Whether the commissioner plays, once the season exists.
export function CommissionerMemberField({ form, locks, onChange }: SettingsFieldsProps) {
  return (
    <SelectField
      label="Include me as a member"
      lockedReason={locks?.commissioner}
      onChange={(value) => onChange({ includeCommissionerAsMember: value === "included" })}
      options={[
        { label: "Included", value: "included" },
        { label: "Excluded", value: "excluded" }
      ]}
      value={form.includeCommissionerAsMember ? "included" : "excluded"}
    />
  );
}

export function DeckAndPackFields({
  errors = {},
  form,
  isNew = false,
  onChange,
  season
}: SettingsFieldsProps & {
  // The server's refusals, by field (#459).
  errors?: { initialPackCount?: string; seasonPackCount?: string };
  // The saved season, whose pools can hold the pack counts up.
  season?: SeasonDetail;
}) {
  const hasAdditionalSets = form.additionalSets.length > 0;
  return (
    <>
      <SelectField
        label="Deck minimum size"
        onChange={(deckMinimumSize) => onChange({ deckMinimumSize })}
        options={["40", "60", "100"]}
        value={form.deckMinimumSize}
      />
      <SelectField
        label="Max copies per card"
        onChange={(maxCopiesPerCard) => onChange({ maxCopiesPerCard })}
        options={[{ label: "Unlimited", value: "" }, "1", "2", "3", "4"]}
        value={form.maxCopiesPerCard}
      />
      <SelectField
        error={errors.initialPackCount}
        help={season && season.minInitialPackCount > 0 ? `Lowest allowed now: ${season.minInitialPackCount}.` : undefined}
        label="Initial pack count"
        lockedReason={season?.initialPackCountLocked ? "Pre-Week 1 has closed." : null}
        onChange={(initialPackCount) => onChange({ initialPackCount })}
        options={range(6, 10)}
        value={form.initialPackCount}
      />
      <SelectField
        error={errors.seasonPackCount}
        help={`Include 1 pack per bye week.${
          season && season.minSeasonPackCount > 0 ? ` Lowest allowed now: ${season.minSeasonPackCount}.` : ""
        }`}
        label="Season packs"
        onChange={(seasonPackCount) => onChange({ seasonPackCount })}
        options={range(0, 20)}
        value={form.seasonPackCount}
      />
      <SelectField
        help={isNew ? "From the additional sets" : undefined}
        isDisabled={!hasAdditionalSets}
        label="Additional set packs"
        onChange={(secondarySeasonPackCount) => onChange({ secondarySeasonPackCount })}
        options={range(0, 20)}
        value={hasAdditionalSets ? form.secondarySeasonPackCount : "0"}
      />
    </>
  );
}

export function PlayoffFields({
  form,
  isNew = false,
  locks = {},
  onChange,
  season,
  showMissing = false
}: SettingsFieldsProps & { season?: SeasonDetail }) {
  const errors = seasonDateErrors(form);
  const published = publishedSeason(season);
  const limit = numberField(form.participantLimit, SEASON_SETTING_DEFAULTS.participantLimit);
  return (
    <>
      <DateField
        error={errors.playoffStartDate}
        help={isNew ? "Fills in the day after the regular season ends" : undefined}
        isMissing={showMissing && !form.playoffStartDate}
        isRequired={isNew || published !== null}
        label="Playoff start date"
        lockedReason={locks.playoffs}
        onChange={(playoffStartDate) => onChange({ playoffStartDate })}
        savedDate={published?.playoffStartDate}
        value={form.playoffStartDate}
      />
      <DateField
        error={errors.playoffEndDate}
        help={isNew ? "On or after the playoff start" : undefined}
        isMissing={showMissing && !form.playoffEndDate}
        isRequired={isNew || published !== null}
        label="Playoff end date"
        lockedReason={locks.playoffs}
        onChange={(playoffEndDate) => onChange({ playoffEndDate })}
        savedDate={published?.playoffEndDate}
        value={form.playoffEndDate}
      />
      <div className="psl-commissioner-field">
        <span className="psl-commissioner-field-label">Playoff format</span>
        <p>{playoffFormatSummary(season ? playoffPlayerCount(season, limit) : limit)}</p>
      </div>
    </>
  );
}

function FieldLabel({ children, id, isRequired = false }: { children: string; id?: string; isRequired?: boolean }) {
  return (
    <span className="psl-commissioner-field-label" id={id}>
      {children}
      {isRequired ? (
        <span aria-hidden="true" className="psl-commissioner-required">
          {" *"}
        </span>
      ) : null}
    </span>
  );
}

interface FieldProps {
  className?: string;
  error?: string | null;
  help?: string | null;
  isRequired?: boolean;
  label: string;
  // Off for good, with a lock and this in place of the help.
  lockedReason?: string | null;
}

// A label over its control, then the help and the error the control names.
export function SettingsField({
  children,
  className = "",
  error,
  help: openHelp,
  isRequired,
  label,
  lockedReason
}: FieldProps & {
  // Gets the ids of the help and the error, for its aria-describedby.
  children: (describedBy: string | undefined) => ReactNode;
}) {
  const id = useId();
  const help = lockedReason ?? openHelp;
  const notes = [help ? `${id}-help` : null, error ? `${id}-error` : null].filter(Boolean);
  return (
    <label className={`psl-commissioner-field ${className}`.trim()}>
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      {children(notes.join(" ") || undefined)}
      {/* Spans, not paragraphs: a label holds only phrasing content. */}
      {help ? (
        <span className="help" id={`${id}-help`}>
          {help}
        </span>
      ) : null}
      {error ? (
        <span className="help is-danger" id={`${id}-error`}>
          {error}
        </span>
      ) : null}
    </label>
  );
}

export function SelectField({
  isDisabled = false,
  onChange,
  options,
  value,
  ...field
}: FieldProps & {
  isDisabled?: boolean;
  onChange: (value: string) => void;
  options: SelectOption[];
  value: string;
}) {
  const isLocked = Boolean(field.lockedReason);
  const items = options.map((option) => (typeof option === "string" ? { label: option, value: option } : option));
  return (
    <SettingsField {...field}>
      {(describedBy) => (
        <span className={`select is-fullwidth${isLocked ? " is-locked" : ""}`}>
          <select
            aria-describedby={describedBy}
            aria-invalid={field.error ? true : undefined}
            aria-label={field.label}
            disabled={isDisabled || isLocked}
            onChange={(event) => onChange(event.target.value)}
            value={value}
          >
            {/* A saved value the list doesn't offer still shows, and saves as it is. */}
            {items.some((item) => item.value === value) ? null : <option value={value}>{value}</option>}
            {items.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          {isLocked ? <Lock aria-hidden="true" size={14} /> : null}
        </span>
      )}
    </SettingsField>
  );
}

function DateField({
  error: orderError,
  isMissing = false,
  onChange,
  savedDate,
  value,
  ...field
}: FieldProps & {
  isMissing?: boolean;
  onChange: (value: string) => void;
  // A published season's saved date, which a save can't remove (#911).
  savedDate?: string | null;
  value: string;
}) {
  const error =
    orderError ?? (savedDate && !value ? `${field.label} can't be removed once the season is published.` : null);
  return (
    <SettingsField {...field} error={error ?? (isMissing && !field.help ? "Needed to publish" : null)}>
      {(describedBy) => (
        <span className={`psl-commissioner-date${field.lockedReason ? " is-locked" : ""}`}>
          <input
            aria-describedby={describedBy}
            // A blank date saves unless it removes a published season's date, so only a wrong or removed one is invalid.
            aria-invalid={error ? true : undefined}
            aria-label={field.label}
            className={`input${isMissing ? " is-missing" : ""}`}
            disabled={Boolean(field.lockedReason)}
            onChange={(event) => onChange(event.target.value)}
            type="date"
            value={value}
          />
          {field.lockedReason ? <Lock aria-hidden="true" size={14} /> : null}
        </span>
      )}
    </SettingsField>
  );
}

// The picked sets once they can't change: the chips without their ✕.
function LockedSets({ label, reason, sets }: { label: string; reason: string; sets: SetChoice[] }) {
  const id = useId();
  return (
    <div className="psl-commissioner-field is-span-2">
      <FieldLabel id={id}>{label}</FieldLabel>
      <div aria-describedby={`${id}-help`} aria-labelledby={id} className="psl-set-chips is-locked" role="group">
        {sets.length === 0
          ? "None"
          : sets.map((set) => (
              <span className="psl-commissioner-set" key={set.id}>
                {set.label}
              </span>
            ))}
        <Lock aria-hidden="true" size={14} />
      </div>
      <span className="help" id={`${id}-help`}>
        {reason}
      </span>
    </div>
  );
}

// Sets from a searchable list, grouped by release: one, or any number shown as chips.
function SetPicker({
  help,
  isMissing = false,
  isRequired = false,
  label,
  mode,
  onChange,
  selected
}: {
  help?: string;
  isMissing?: boolean;
  isRequired?: boolean;
  label: string;
  mode: "multiple" | "single";
  onChange: (sets: SetChoice[]) => void;
  selected: SetChoice[];
}) {
  const helpId = useId();
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  // null while a search runs.
  const [sets, setSets] = useState<SetSearchItem[] | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const selectedIds = selected.map((set) => set.id);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    let isMounted = true;
    setSets(null);
    setHasFailed(false);
    void searchSets({ query, limit: 50 }).then(
      (response) => {
        if (isMounted) {
          setSets(response.items);
        }
      },
      () => {
        if (isMounted) {
          setHasFailed(true);
        }
      }
    );
    return () => {
      isMounted = false;
    };
  }, [isOpen, query]);

  // Moving to anything outside closes the list, so it covers no field and only one is open.
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const closeOutside = (event: FocusEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener("focusin", closeOutside);
    return () => document.removeEventListener("focusin", closeOutside);
  }, [isOpen]);

  // The control that had the focus is gone, so the picker's own button takes it.
  function close() {
    setIsOpen(false);
    triggerRef.current?.focus();
  }

  // One set or a whole group: added, or taken off when all of it is on.
  function toggle(items: SetSearchItem[]) {
    if (mode === "single") {
      onChange(items.map(setChoice));
      close();
      return;
    }
    const ids = items.map((item) => item.id);
    onChange(
      ids.every((id) => selectedIds.includes(id))
        ? selected.filter((set) => !ids.includes(set.id))
        : [...selected, ...items.filter((item) => !selectedIds.includes(item.id)).map(setChoice)]
    );
  }

  const option = (set: SetSearchItem) => (
    <label className="psl-filter-option" key={set.id}>
      <input
        checked={selectedIds.includes(set.id)}
        className="psl-checkbox"
        onChange={() => toggle([set])}
        type="checkbox"
      />
      <span>{setChoice(set).label}</span>
    </label>
  );

  return (
    <div className={`psl-commissioner-field${mode === "multiple" ? " is-span-2" : ""}`}>
      <FieldLabel isRequired={isRequired}>{label}</FieldLabel>
      <div
        className="psl-filter-dropdown"
        onKeyDown={(event) => {
          if (event.key === "Escape" && isOpen) {
            event.stopPropagation();
            close();
          }
        }}
        ref={pickerRef}
      >
        {mode === "single" ? (
          <button
            aria-describedby={help ? helpId : undefined}
            aria-expanded={isOpen}
            aria-label={label}
            className={`psl-set-picker-trigger${isMissing ? " is-missing" : ""}`}
            onClick={() => setIsOpen((open) => !open)}
            ref={triggerRef}
            type="button"
          >
            <span>{selected[0]?.label ?? "Select set"}</span>
            <ChevronDown aria-hidden="true" size={14} />
          </button>
        ) : (
          <div className="psl-set-chips">
            {selected.map((set) => (
              <button
                aria-label={`Remove ${set.label}`}
                className="psl-vault-filter-chip"
                key={set.id}
                onClick={() => {
                  onChange(selected.filter((other) => other.id !== set.id));
                  triggerRef.current?.focus();
                }}
                type="button"
              >
                <span>{set.label}</span>
                <X aria-hidden="true" size={12} />
              </button>
            ))}
            <button
              aria-describedby={help ? helpId : undefined}
              aria-expanded={isOpen}
              aria-label={label}
              className="psl-set-chips-add"
              onClick={() => setIsOpen((open) => !open)}
              ref={triggerRef}
              type="button"
            >
              Add sets
              <ChevronDown aria-hidden="true" size={14} />
            </button>
          </div>
        )}
        {isOpen ? (
          <div className="psl-filter-dropdown-menu psl-set-picker-menu">
            <div className="control psl-set-filter-search">
              <input
                aria-label={`Filter ${label.toLowerCase()} sets`}
                className="input"
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  // Enter only filters here; left alone it submits the form and saves.
                  if (event.key === "Enter") {
                    event.preventDefault();
                  }
                }}
                placeholder="Filter sets"
                type="search"
                value={query}
              />
            </div>
            {mode === "multiple" && selected.length > 0 ? (
              <button
                className="button psl-filter-clear-option"
                onClick={() => {
                  onChange([]);
                  setQuery("");
                  close();
                }}
                type="button"
              >
                Clear selected
              </button>
            ) : null}
            <div className="psl-filter-option-list">
              {hasFailed ? (
                <p className="help is-danger" role="alert">
                  The sets couldn&apos;t be loaded.
                </p>
              ) : sets === null ? (
                <p className="psl-filter-empty">Loading sets...</p>
              ) : sets.length === 0 ? (
                <p className="psl-filter-empty">No sets found.</p>
              ) : (
                groupSets(sets).map(([groupName, items]) =>
                  items.length === 1 ? (
                    option(items[0])
                  ) : (
                    <SetGroup
                      isExpanded={expandedGroups.includes(groupName)}
                      key={groupName}
                      name={groupName}
                      onToggleExpanded={() =>
                        setExpandedGroups((current) =>
                          current.includes(groupName)
                            ? current.filter((name) => name !== groupName)
                            : [...current, groupName]
                        )
                      }
                      selection={
                        mode === "multiple" ? (
                          <label className="psl-filter-option psl-set-filter-group-option">
                            <input
                              checked={items.every((set) => selectedIds.includes(set.id))}
                              className="psl-checkbox"
                              onChange={() => toggle(items)}
                              type="checkbox"
                            />
                            <span>{groupName}</span>
                          </label>
                        ) : (
                          <div className="psl-filter-option psl-set-filter-group-option">
                            <span>{groupName}</span>
                          </div>
                        )
                      }
                    >
                      {items.map(option)}
                    </SetGroup>
                  )
                )
              )}
            </div>
          </div>
        ) : null}
      </div>
      {help ? (
        <span className="help" id={helpId}>
          {help}
        </span>
      ) : null}
    </div>
  );
}

function SetGroup({
  children,
  isExpanded,
  name,
  onToggleExpanded,
  selection
}: {
  children: ReactNode;
  isExpanded: boolean;
  name: string;
  onToggleExpanded: () => void;
  selection: ReactNode;
}) {
  const ExpandIcon = isExpanded ? ChevronDown : ChevronRight;
  return (
    <div className="psl-set-filter-group">
      <div className="psl-set-filter-group-header">
        {selection}
        <button
          aria-expanded={isExpanded}
          aria-label={`${isExpanded ? "Collapse" : "Expand"} ${name} sets`}
          className="button psl-set-filter-expand"
          onClick={onToggleExpanded}
          type="button"
        >
          <ExpandIcon aria-hidden="true" size={15} />
        </button>
      </div>
      {isExpanded ? <div className="psl-set-filter-children">{children}</div> : null}
    </div>
  );
}

// The sets by release, each group where its first set is.
function groupSets(sets: SetSearchItem[]): Array<[string, SetSearchItem[]]> {
  const setNames = new Set(sets.map((set) => set.name));
  const groups = new Map<string, SetSearchItem[]>();
  for (const set of sets) {
    const name = setGroupName(set.name, setNames);
    groups.set(name, [...(groups.get(name) ?? []), set]);
  }
  return [...groups];
}

function setGroupName(name: string, setNames: Set<string>): string {
  const separatorIndex = name.indexOf(":");
  if (separatorIndex > 0) {
    return name.slice(0, separatorIndex).trim();
  }
  const release = SET_GROUP_SUFFIXES.filter((suffix) => name.endsWith(suffix))
    .map((suffix) => name.slice(0, -suffix.length).trim())
    .find((baseName) => setNames.has(baseName));
  return release ?? name;
}

function range(start: number, end: number): string[] {
  return Array.from({ length: end - start + 1 }, (_, index) => String(start + index));
}
