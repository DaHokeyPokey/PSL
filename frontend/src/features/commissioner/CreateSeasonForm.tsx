import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { useAuthSession } from "../../app/AuthSessionContext";
import { hasPermission } from "../../auth/permissions";
import {
  SeasonCreatePayload,
  SeasonDetail,
  type CreateSeasonDefaults,
  type SeasonRulesState,
  createSeason,
  deleteSeasonDraft,
  loadAllCommissionerDraftSeasons,
  loadCreateSeasonDefaults,
  loadSeason,
  publishSeason,
  saveSeasonRules,
  updateSeasonDraft
} from "../../api/seasons";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import {
  isSeasonRulesStale,
  isSeasonSettingsStale,
  RULES_MATCH_SAVED_COPY,
  safeSeasonError
} from "../seasons/seasonErrors";
import { numberField, SEASON_SETTING_DEFAULTS, seasonDateErrors } from "../seasons/seasonSettings";
import { SeasonRulesEditor, UseSavedRulesButton } from "./SeasonRulesEditor";
import {
  CalendarFields,
  DeckAndPackFields,
  focusWrongDate,
  ParticipantLimitField,
  PlayoffFields,
  SetFields,
  SettingsField,
  settingsFormFromSeason,
  settingsPayload,
  SettingsSection,
  type SeasonSettingsForm
} from "./SeasonSettingsFields";

interface CreateSeasonFormState extends SeasonSettingsForm {
  name: string;
  rulesText: string;
}

// Its keys are in the order settingsFormFromSeason gives them, since the form's edits are found by comparing JSON.
const DEFAULT_FORM: CreateSeasonFormState = {
  additionalSets: [],
  businessTimezone: SEASON_SETTING_DEFAULTS.businessTimezone,
  deckMinimumSize: String(SEASON_SETTING_DEFAULTS.deckMinimumSize),
  includeCommissionerAsMember: true,
  initialPackCount: String(SEASON_SETTING_DEFAULTS.initialPackCount),
  maxCopiesPerCard: "",
  participantLimit: String(SEASON_SETTING_DEFAULTS.participantLimit),
  playoffEndDate: "",
  playoffSlots: String(SEASON_SETTING_DEFAULTS.playoffSlots),
  playoffStartDate: "",
  primarySet: null,
  seasonEndDate: "",
  seasonPackCount: String(SEASON_SETTING_DEFAULTS.seasonPackCount),
  seasonStartDate: "",
  secondarySeasonPackCount: String(SEASON_SETTING_DEFAULTS.secondarySeasonPackCount),
  weekStartDay: "saturday",
  name: "",
  rulesText: ""
};
const SEASON_START_WEEK_DAY_ERROR = "The season must start on its week start day.";
const INITIAL_PACKS_ERROR = "Initial pack count cannot exceed season packs.";
const ADDITIONAL_PACKS_ERROR = "Additional set packs require an additional set.";

type PublishCheck =
  | "name"
  | "initialPacks"
  | "additionalPacks"
  | "weekDay"
  | "primarySet"
  | "seasonStartDate"
  | "seasonEndDate"
  | "playoffStartDate"
  | "playoffEndDate"
  | "seasonOrder"
  | "playoffOrder"
  | "playoffEndOrder";

interface FormProblem {
  check: PublishCheck;
  message: string;
}

// Before you can publish (#688): a row per check publishFormProblems runs; Go moves to the field labelled `field`.
// An ifUnmet row is a pack setting or a date order (#727), listed only while the form refuses it.
const PUBLISH_CHECKLIST: Array<{ check: PublishCheck; field: string; ifUnmet?: true; label: string }> = [
  { check: "name", field: "Season name", label: "Season name" },
  { check: "primarySet", field: "Primary deck set", label: "Primary deck set" },
  { check: "seasonStartDate", field: "Season start date", label: "Season start date" },
  { check: "weekDay", field: "Season start date", label: "Season starts on its week start day" },
  { check: "seasonEndDate", field: "Regular season end date", label: "Regular season end date" },
  { check: "playoffStartDate", field: "Playoff start date", label: "Playoff start date" },
  { check: "playoffEndDate", field: "Playoff end date", label: "Playoff end date" },
  { check: "initialPacks", field: "Initial pack count", ifUnmet: true, label: INITIAL_PACKS_ERROR },
  { check: "additionalPacks", field: "Additional sets", ifUnmet: true, label: ADDITIONAL_PACKS_ERROR },
  {
    check: "seasonOrder",
    field: "Regular season end date",
    ifUnmet: true,
    label: "The season ends on or after its start date."
  },
  {
    check: "playoffOrder",
    field: "Playoff start date",
    ifUnmet: true,
    label: "Playoffs start after the regular season ends."
  },
  {
    check: "playoffEndOrder",
    field: "Playoff end date",
    ifUnmet: true,
    label: "Playoffs end on or after their start date."
  }
];
const CHECK_STATUS = {
  done: { className: "is-done", icon: "✓", text: "Done: " },
  kept: { className: "is-info", icon: "i", text: "Allowed: " },
  needed: { className: "is-needed", icon: "!", text: "Needed: " },
  rule: { className: "is-info", icon: "i", text: "Rule: " }
};

// A draft whose settings saved but whose rules did not: the save failed, with its own safe message (#361).
class RulesNotSavedError extends Error {
  constructor() {
    super("Season settings were saved, but the rules could not be saved. Try again.");
  }
}
const DATE_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function CreateSeasonForm({
  onDraftCount,
  onSeasonsChange
}: {
  // Told how many saved drafts there are, for the rail (#722).
  onDraftCount: (count: number) => void;
  // Told after a publish, which can move the dashboard's focus to the new season (#724).
  onSeasonsChange: () => void;
}) {
  const session = useAuthSession();
  const navigate = useNavigate();
  const [form, setForm] = useState<CreateSeasonFormState>(DEFAULT_FORM);
  const activeDraftIdRef = useRef<string | null>(null);
  // The open draft as the server last answered it: a draft save sends back its settings version (#909), and its rules tell
  // an edit made here from one made elsewhere. A ref, so a retry of a step that already saved uses that save's answer.
  const savedDraftRef = useRef<SeasonDetail | null>(null);
  // Fields the commissioner has set since the form started or the draft was loaded: defaults that arrive late (#869) and
  // the playoff start that follows the season's end leave them alone.
  const editedFieldsRef = useRef(new Set<keyof CreateSeasonFormState>());
  const [drafts, setDrafts] = useState<SeasonDetail[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [createDefaults, setCreateDefaults] = useState<CreateSeasonDefaults | null>(null);
  // For a reset: its confirm step can have opened before the defaults were in (#869).
  const createDefaultsRef = useRef<CreateSeasonDefaults | null>(null);
  // Changes when the form is replaced, so an open set list starts over with it.
  const [formKey, setFormKey] = useState(0);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [isLoadingDefaults, setIsLoadingDefaults] = useState(true);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isDeletingDraft, setIsDeletingDraft] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [error, setError] = useState<ReactNode>(null);
  const [publishedPath, setPublishedPath] = useState<string | null>(null);
  const { confirmAction, confirmElements } = useConfirmAction({ hasQuietCancel: true });
  const bandHeadingId = useId();
  const draftsHeadingId = useId();
  const draftsHelpId = useId();
  const statusHeadingId = useId();
  const publishChecklistId = useId();
  const activeDraft = drafts.find((draft) => draft.id === activeDraftId);
  // The form differs from the loaded draft, or from a new form; leaving with edits warns (#361).
  const isFormDirty =
    JSON.stringify(form) !==
    JSON.stringify(activeDraft ? formFromSeason(activeDraft) : formWithCreateDefaults(createDefaults));
  // "Yours match the saved copy" stops being true once the rules differ from the reloaded draft's (#969).
  const shownError =
    error === RULES_MATCH_SAVED_COPY && form.rulesText !== (activeDraft?.rulesText ?? "") ? null : error;
  const leaveWarning = useUnsavedChangesWarning(isFormDirty, "this form");
  const canPublishSeason =
    session.status === "authenticated" &&
    hasPermission(session.user.permissions, "season_lifecycle.write");
  const unmetPublishChecks = publishFormProblems(form, activeDraft).map((problem) => problem.check);
  const isFormReadyToPublish = unmetPublishChecks.length === 0;
  const publishReadinessError = seasonStartWeekDayError(form, activeDraft);
  const isBusy = isSaving || isPublishing || isDeletingDraft;
  // A new draft saved before its defaults are in would lose its start date (#869).
  const isSaveOff = isBusy || (isLoadingDefaults && activeDraftId === null);

  // Goes on a render after a publish, once the cleared form no longer holds the leave warning.
  useEffect(() => {
    if (publishedPath) {
      navigate(publishedPath, { state: { successMessage: "Season saved and published." } });
    }
  }, [navigate, publishedPath]);

  useEffect(() => {
    let isMounted = true;
    void loadCreateSeasonDefaults()
      .then((defaults) => {
        if (!isMounted) {
          return;
        }
        createDefaultsRef.current = defaults;
        setCreateDefaults(defaults);
        setForm((current) => {
          if (activeDraftIdRef.current !== null) {
            return current;
          }
          const edited = editedFieldsRef.current;
          return {
            ...current,
            seasonStartDate: edited.has("seasonStartDate") ? current.seasonStartDate : defaults.seasonStartDate,
            weekStartDay: edited.has("weekStartDay") ? current.weekStartDay : defaults.weekStartDay
          };
        });
      })
      .catch((caught) => {
        void caught;
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingDefaults(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    void loadAllCommissionerDraftSeasons()
      .then((loaded) => {
        if (isMounted) {
          // A draft saved while the pages loaded stays first, and none is listed twice (#727).
          setDrafts((current) => [...current, ...loaded].reduceRight<SeasonDetail[]>(upsertDraft, []));
          setSelectedDraftId("");
          setDraftError(null);
        }
      })
      .catch((caught) => {
        void caught;
        if (isMounted) {
          setDraftError("The saved drafts couldn't be loaded.");
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoadingDrafts(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (!isLoadingDrafts && draftError === null) {
      onDraftCount(drafts.length);
    }
  }, [draftError, drafts.length, isLoadingDrafts, onDraftCount]);

  function changeForm(patch: Partial<CreateSeasonFormState>) {
    const edited = editedFieldsRef.current;
    for (const field of Object.keys(patch) as Array<keyof CreateSeasonFormState>) {
      edited.add(field);
    }
    const followingDay = patch.seasonEndDate ? nextDateInputValue(patch.seasonEndDate) : null;
    const fillsPlayoffStart = followingDay !== null && !edited.has("playoffStartDate");
    setForm((current) => ({ ...current, ...patch, ...(fillsPlayoffStart ? { playoffStartDate: followingDay } : {}) }));
  }

  function resetFormState() {
    activeDraftIdRef.current = null;
    savedDraftRef.current = null;
    editedFieldsRef.current.clear();
    setActiveDraftId(null);
    setSelectedDraftId("");
    setForm(formWithCreateDefaults(createDefaultsRef.current));
    setFormKey((key) => key + 1);
  }

  // Throws RulesNotSavedError when the draft's settings saved but its rules did not; the form keeps its edits for a retry.
  async function persistDraft(draftId = activeDraftId): Promise<SeasonDetail> {
    const payload = toPayload(form);
    if (draftId === null) {
      const createdSeason = await createSeason(payload);
      savedDraftRef.current = createdSeason;
      return createdSeason;
    }
    // The rules the editor started from: the settings answer can carry newer ones saved elsewhere, so the draft keeps
    // these until this form saves or reloads its rules (#969).
    const loaded = savedDraftRef.current;
    const savedSeason = await updateSeasonDraft(draftId, payload, loaded?.settingsVersion ?? null);
    savedDraftRef.current = loaded ? { ...savedSeason, ...rulesOf(loaded) } : savedSeason;
    // A saved draft's rules have their own endpoint, which keeps every version. Rules not edited here are never sent:
    // they would put an older copy back over one saved elsewhere.
    if (form.rulesText === (savedSeason.rulesText ?? "") || form.rulesText === (loaded?.rulesText ?? "")) {
      return savedSeason;
    }
    try {
      const withRules = {
        ...savedSeason,
        ...(await saveSeasonRules(draftId, form.rulesText, loaded?.rulesVersion ?? null))
      };
      // Before any publish, so a stale save after a failed one compares the editor with the rules now saved (#909).
      savedDraftRef.current = withRules;
      return withRules;
    } catch (caught) {
      setDrafts((current) => upsertDraft(current, savedSeason));
      // Saved elsewhere since the form loaded them: the caller reloads the draft and keeps this text (#969).
      throw isSeasonRulesStale(caught) ? caught : new RulesNotSavedError();
    }
  }

  // Opens a loaded draft, or the one just saved (#727), in the form.
  function openDraft(draft: SeasonDetail) {
    activeDraftIdRef.current = draft.id;
    savedDraftRef.current = draft;
    setActiveDraftId(draft.id);
    setSelectedDraftId("");
    setForm(formFromSeason(draft));
    setFormKey((key) => key + 1);
    setError(null);
  }

  // Saved elsewhere since the form loaded the draft (#909), or its rules (#969): the form shows the draft as it is now, so
  // no old value goes back. False for any other refusal, or when the draft can't be loaded again.
  async function reopenStaleDraft(caught: unknown, draftId: string | null): Promise<boolean> {
    const rulesStale = isSeasonRulesStale(caught);
    if (!(isSeasonSettingsStale(caught) || rulesStale) || draftId === null) {
      return false;
    }
    // Read here, where both checks have narrowed the refusal.
    const refusal = caught.userMessage;
    const reloaded = await loadSeason(draftId).catch(() => null);
    if (!reloaded) {
      return false;
    }
    if (reloaded.status !== "draft") {
      // Published elsewhere (AID-979): it leaves Saved drafts, and nothing here saves or publishes it again.
      setDrafts((current) => current.filter((draft) => draft.id !== reloaded.id));
      activeDraftIdRef.current = null;
      savedDraftRef.current = null;
      setActiveDraftId(null);
      setSelectedDraftId("");
      setError(
        <>
          This draft was published elsewhere, so it can't be saved here. Change its settings in{" "}
          <Link to={`/commissioner/seasons/${encodeURIComponent(reloaded.id)}/manage`}>Manage season</Link>.
        </>
      );
      return true;
    }
    // Rules edited here stay in the editor, still unsaved; unedited ones take the saved copy (AID-980).
    const loadedRules = savedDraftRef.current?.rulesText ?? "";
    const savedRules = reloaded.rulesText ?? "";
    const keptRules = form.rulesText !== loadedRules && form.rulesText !== savedRules ? form.rulesText : null;
    setDrafts((current) => upsertDraft(current, reloaded));
    editedFieldsRef.current.clear();
    openDraft(reloaded);
    if (keptRules === null) {
      // A refused rules save was sent only for rules edited here, so the reload already holds them.
      setError(rulesStale ? RULES_MATCH_SAVED_COPY : refusal);
      return true;
    }
    setForm((current) => ({ ...current, rulesText: keptRules }));
    setError(
      // Unchanged saved rules mean only the settings were refused; a refused rules save always offers the saved ones,
      // even when they were put back as this form loaded them.
      !rulesStale && savedRules === loadedRules ? (
        refusal
      ) : (
        <>
          {refusal}{" "}
          {rulesStale
            ? "Yours are still in the editor, not saved."
            : "The rules were changed there too; yours are still in the editor, not saved."}{" "}
          <UseSavedRulesButton
            onClick={() => {
              setForm((current) => ({ ...current, rulesText: savedRules }));
              setError(null);
            }}
          />
        </>
      )
    );
    return true;
  }

  function handleLoadSelectedDraft() {
    const draft = drafts.find((candidate) => candidate.id === selectedDraftId);
    if (draft) {
      // Loading replaces the form, so it confirms first, as a discard when the form has edits (#361).
      confirmAction({
        confirmLabel: "Load draft",
        danger: isFormDirty,
        message: `Load draft ${draft.name}? It replaces what's in the form now.`,
        run: () => {
          // A save keeps this, so a playoff start set by hand stays set by hand (#727).
          editedFieldsRef.current.clear();
          openDraft(draft);
        },
        success: `Draft ${draft.name} loaded.`,
        title: "Load draft"
      });
    }
  }

  function openDeleteSelectedDraft() {
    const draft = drafts.find((candidate) => candidate.id === selectedDraftId);
    if (!draft) {
      return;
    }
    setError(null);
    confirmAction({
      confirmLabel: "Delete draft",
      danger: true,
      message: `Delete this season draft? This removes the saved draft and keeps published seasons unchanged. ${CANNOT_UNDO}`,
      run: async () => {
        setIsDeletingDraft(true);
        try {
          await deleteSeasonDraft(draft.id);
          setDrafts((current) => current.filter((candidate) => candidate.id !== draft.id));
          setSelectedDraftId("");
          if (activeDraftIdRef.current === draft.id) {
            resetFormState();
          }
        } catch (caught) {
          throw new Error(safeSeasonError(caught, "We could not delete this draft."));
        } finally {
          setIsDeletingDraft(false);
        }
      },
      success: "Draft deleted.",
      title: `Delete ${draft.name}`
    });
  }

  function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationError = validateDraftForm(form, activeDraft);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    // A wrong date says why next to its field, so a refused save only moves there (#727).
    if (focusWrongDate(event.currentTarget)) {
      return;
    }

    confirmAction({
      confirmLabel: "Save draft",
      message: `Save the draft ${form.name.trim()}?`,
      run: async () => {
        setIsSaving(true);
        try {
          const savedSeason = await persistDraft();
          setDrafts((current) => upsertDraft(current, savedSeason));
          openDraft(savedSeason);
          return undefined;
        } catch (caught) {
          if (await reopenStaleDraft(caught, activeDraftId)) {
            return null;
          }
          throw caught instanceof RulesNotSavedError
            ? caught
            : new Error(safeSeasonError(caught, "We could not save this draft."));
        } finally {
          setIsSaving(false);
        }
      },
      success: "Draft saved.",
      title: "Save draft"
    });
  }

  function handleSaveAndPublish() {
    if (!canPublishSeason) {
      setError("You do not have permission to publish seasons.");
      return;
    }
    const validationError = validatePublishForm(form, activeDraft);
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    // Kept across retries of this step, so a retry after a failed publish updates the season it created (#636).
    let draftId = activeDraftId;
    confirmAction({
      confirmLabel: "Save and publish",
      message: `Save and publish ${form.name.trim()}?`,
      run: async () => {
        setIsPublishing(true);
        try {
          const savedSeason = await persistDraft(draftId);
          draftId = savedSeason.id;
          setDrafts((current) => upsertDraft(current, savedSeason));
          // The ref too, so deleting this draft after a failed publish starts the form over (#688).
          activeDraftIdRef.current = savedSeason.id;
          setActiveDraftId(savedSeason.id);
          const publishedSeason = await publishSeason(savedSeason.id);
          setDrafts((current) => current.filter((draft) => draft.id !== savedSeason.id));
          resetFormState();
          onSeasonsChange();
          // A season starting today publishes straight to active, which only the Dashboard shows.
          setPublishedPath(publishedSeason.status === "active" ? "/commissioner" : "/commissioner/upcoming-seasons");
          return null;
        } catch (caught) {
          if (await reopenStaleDraft(caught, draftId)) {
            return null;
          }
          throw caught instanceof RulesNotSavedError
            ? caught
            : new Error(safeSeasonError(caught, "We could not publish this season."));
        } finally {
          setIsPublishing(false);
        }
      },
      title: "Save and publish"
    });
  }

  function confirmClearDraftForm() {
    setError(null);
    confirmAction({
      confirmLabel: "Clear draft",
      danger: true,
      message: "Discard unsaved changes to this draft form? This clears the form and keeps any saved drafts unchanged.",
      run: resetFormState,
      success: "Draft form cleared.",
      title: "Clear draft form"
    });
  }

  const settingsFields = { form, isNew: true, onChange: changeForm, showMissing: activeDraft !== undefined };

  return (
    <>
      <form className="psl-commissioner-column" onSubmit={handleSaveDraft}>
        <section aria-labelledby={bandHeadingId} className="box psl-season-panel">
          <div className="psl-season-band psl-commissioner-band is-page">
            <div className="psl-season-band-title">
              <p className="psl-season-kicker">Season draft</p>
              <h2 className="psl-season-band-name" id={bandHeadingId}>
                {activeDraft ? activeDraft.name : "New season setup"}
              </h2>
              <p className="psl-season-band-facts">{activeDraft ? "Saved draft" : "Not saved yet"}</p>
            </div>
            <div className="psl-season-band-actions">
              <button className="button is-ghost" disabled={isBusy} onClick={confirmClearDraftForm} type="button">
                Clear draft
              </button>
              <button className="button" disabled={isSaveOff} type="submit">
                {isSaving ? "Saving" : "Save draft"}
              </button>
              <button
                aria-describedby={publishChecklistId}
                className="button is-primary"
                disabled={isSaveOff || !canPublishSeason || !isFormReadyToPublish}
                onClick={handleSaveAndPublish}
                type="button"
              >
                {isPublishing ? "Publishing" : "Save and publish"}
              </button>
            </div>
          </div>
        </section>
        <div className="psl-commissioner-create">
          <div className="box psl-season-panel">
            {shownError ? (
              <p className="psl-match-inline is-error" role="alert">
                {shownError}
              </p>
            ) : publishReadinessError ? (
              <p className="psl-match-inline is-error">{publishReadinessError}</p>
            ) : null}
            <SettingsSection heading="h3" label="01 · Season">
              <SettingsField className="is-span-2" isRequired label="Season name">
                {() => (
                  <input
                    aria-label="Season name"
                    className="input"
                    onChange={(event) => changeForm({ name: event.target.value })}
                    required
                    type="text"
                    value={form.name}
                  />
                )}
              </SettingsField>
              <ParticipantLimitField {...settingsFields} />
              <label className="psl-commissioner-checkbox is-span-all">
                <input
                  checked={form.includeCommissionerAsMember}
                  className="psl-checkbox"
                  onChange={(event) => changeForm({ includeCommissionerAsMember: event.target.checked })}
                  type="checkbox"
                />
                Include me, the commissioner, as a member
              </label>
            </SettingsSection>
            <SettingsSection heading="h3" key={formKey} label="02 · Sets">
              <SetFields {...settingsFields} />
            </SettingsSection>
            <SettingsSection heading="h3" isFour label="03 · Calendar">
              <CalendarFields {...settingsFields} />
            </SettingsSection>
            <SettingsSection heading="h3" isFour label="04 · Decks and packs">
              <DeckAndPackFields {...settingsFields} />
            </SettingsSection>
            <SettingsSection heading="h3" label="05 · Playoffs">
              <PlayoffFields {...settingsFields} />
            </SettingsSection>
            <div aria-label="06 · Rules" className="psl-commissioner-settings-section" role="group">
              <SeasonRulesEditor
                excludeSeasonId={activeDraftId ?? undefined}
                // A new mount per draft, so a copy still loading for the last one is dropped.
                key={activeDraftId ?? "new"}
                onChange={(rulesText) => changeForm({ rulesText })}
                renderHead={(copyRulesFrom) => (
                  <div className="psl-commissioner-subhead">
                    <h3>06 · Rules</h3>
                    {copyRulesFrom}
                  </div>
                )}
                value={form.rulesText}
              />
            </div>
          </div>
          <div className="psl-commissioner-column">
            <div className="box psl-season-panel">
              <div className="psl-season-panel-head">
                <h3 className="psl-season-panel-title" id={draftsHeadingId}>
                  Saved drafts
                </h3>
                {isLoadingDrafts || draftError ? null : <p className="psl-season-panel-note">{drafts.length}</p>}
              </div>
              <div className="psl-commissioner-form">
                <span className="select is-fullwidth">
                  <select
                    aria-describedby={draftsHelpId}
                    aria-labelledby={draftsHeadingId}
                    disabled={isLoadingDrafts || drafts.length === 0 || isBusy}
                    onChange={(event) => setSelectedDraftId(event.target.value)}
                    value={selectedDraftId}
                  >
                    <option value="">{isLoadingDrafts ? "Loading drafts" : "---"}</option>
                    {drafts.map((draft) => (
                      <option key={draft.id} value={draft.id}>
                        {draft.name}
                      </option>
                    ))}
                  </select>
                </span>
                <div className="psl-commissioner-head-actions">
                  <button
                    aria-describedby={draftsHelpId}
                    className="button"
                    disabled={!selectedDraftId || isLoadingDrafts || isBusy}
                    onClick={handleLoadSelectedDraft}
                    type="button"
                  >
                    Load
                  </button>
                  <button
                    aria-describedby={draftsHelpId}
                    className="button is-danger is-outlined"
                    disabled={!selectedDraftId || isLoadingDrafts || isBusy}
                    onClick={openDeleteSelectedDraft}
                    type="button"
                  >
                    Delete
                  </button>
                </div>
                <p className="help" id={draftsHelpId}>
                  Load and Delete stay off until you pick a draft.
                </p>
                {draftError ? <p className="help is-danger">{draftError}</p> : null}
              </div>
            </div>
            <PublishChecklist
              canPublish={canPublishSeason}
              id={publishChecklistId}
              unmetChecks={unmetPublishChecks}
              weekDay={seasonStartWeekDay(form, activeDraft)}
            />
            <section aria-labelledby={statusHeadingId} className="box psl-season-panel">
              <div className="psl-season-panel-head">
                <h3 className="psl-season-panel-title" id={statusHeadingId}>
                  Draft status
                </h3>
              </div>
              <div className="psl-commissioner-form">
                <p>
                  {activeDraft ? "Editing a saved draft. Save draft keeps it open." : "New season draft"}
                </p>
              </div>
            </section>
          </div>
        </div>
      </form>
      {confirmElements}
      {leaveWarning}
    </>
  );
}

function PublishChecklist({
  canPublish,
  id,
  unmetChecks,
  weekDay
}: {
  canPublish: boolean;
  id: string;
  unmetChecks: PublishCheck[];
  weekDay: ReturnType<typeof seasonStartWeekDay>;
}) {
  const headingId = useId();
  const rows = PUBLISH_CHECKLIST.filter((row) => !row.ifUnmet || unmetChecks.includes(row.check));

  return (
    <section aria-labelledby={headingId} className="box psl-season-panel" id={id}>
      <div className="psl-season-panel-head">
        <h3 className="psl-season-panel-title" id={headingId}>
          Before you can publish
        </h3>
        {canPublish ? <p className="psl-season-panel-note">{unmetChecks.length} left</p> : null}
      </div>
      {canPublish ? (
        <ul className="psl-commissioner-checks">
          {rows.map((row) => {
            const isUnmet = unmetChecks.includes(row.check);
            const status = checklistRowStatus(row, isUnmet, weekDay);
            return (
              <li className={CHECK_STATUS[status].className} key={row.check}>
                <i aria-hidden="true">{CHECK_STATUS[status].icon}</i>
                <span>
                  <span className="is-sr-only">{CHECK_STATUS[status].text}</span>
                  {status === "kept" ? "Starts off its week start day, kept as saved" : row.label}
                </span>
                {isUnmet ? (
                  <button
                    aria-label={`Go to ${row.field}`}
                    className="psl-match-link"
                    // Every field's control carries its label as aria-label.
                    onClick={(event) =>
                      event.currentTarget.form?.querySelector<HTMLElement>(`[aria-label="${row.field}"]`)?.focus()
                    }
                    type="button"
                  >
                    Go <span aria-hidden="true">›</span>
                  </button>
                ) : null}
              </li>
            );
          })}
          <li className={CHECK_STATUS.rule.className}>
            <i aria-hidden="true">{CHECK_STATUS.rule.icon}</i>
            <span>
              <span className="is-sr-only">{CHECK_STATUS.rule.text}</span>
              Playoffs start after the regular season ends, and end on or after they start.
            </span>
          </li>
        </ul>
      ) : (
        <p className="psl-commissioner-form">You need the Season lifecycle permission to publish.</p>
      )}
    </section>
  );
}

// The week-day rule checks nothing without a start date, and lets a saved draft keep its stored pair (#600).
function checklistRowStatus(
  row: (typeof PUBLISH_CHECKLIST)[number],
  isUnmet: boolean,
  weekDay: ReturnType<typeof seasonStartWeekDay>
): keyof typeof CHECK_STATUS {
  if (isUnmet) {
    return "needed";
  }
  if (row.check === "weekDay" && weekDay === "kept") {
    return "kept";
  }
  return row.check === "weekDay" && weekDay === "blank" ? "rule" : "done";
}

function formWithCreateDefaults(defaults: CreateSeasonDefaults | null): CreateSeasonFormState {
  if (defaults === null) {
    return { ...DEFAULT_FORM };
  }
  return {
    ...DEFAULT_FORM,
    seasonStartDate: defaults.seasonStartDate,
    weekStartDay: defaults.weekStartDay
  };
}

function nextDateInputValue(value: string): string | null {
  const match = DATE_INPUT_PATTERN.exec(value);
  if (match === null) {
    return null;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const inputDate = new Date(Date.UTC(year, month - 1, day));
  if (
    inputDate.getUTCFullYear() !== year ||
    inputDate.getUTCMonth() !== month - 1 ||
    inputDate.getUTCDate() !== day
  ) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day + 1));
  return date.toISOString().slice(0, 10);
}

function formFromSeason(season: SeasonDetail): CreateSeasonFormState {
  return { ...settingsFormFromSeason(season), name: season.name, rulesText: season.rulesText ?? "" };
}

function toPayload(form: CreateSeasonFormState): SeasonCreatePayload {
  return { ...settingsPayload(form), name: form.name, rulesText: form.rulesText };
}

// As the server: a start date off the week start day is refused, unless a saved draft keeps both as stored (#600).
function seasonStartWeekDayError(form: CreateSeasonFormState, stored?: SeasonDetail): string | null {
  return seasonStartWeekDay(form, stored) === "off" ? SEASON_START_WEEK_DAY_ERROR : null;
}

// Where the start date falls against the week start day: "kept" is a saved draft's stored off-day pair (#600, #688).
function seasonStartWeekDay(form: CreateSeasonFormState, stored?: SeasonDetail): "blank" | "kept" | "off" | "on" {
  if (!form.seasonStartDate) {
    return "blank";
  }
  const startDay = new Date(`${form.seasonStartDate}T00:00:00Z`)
    .toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" })
    .toLowerCase();
  if (startDay === form.weekStartDay) {
    return "on";
  }
  const keepsStored =
    stored?.seasonStartDate === form.seasonStartDate && stored.weekStartDay === form.weekStartDay;
  return keepsStored ? "kept" : "off";
}

function draftFormProblems(form: CreateSeasonFormState, stored?: SeasonDetail): FormProblem[] {
  const problems: FormProblem[] = [];
  if (!form.name.trim()) {
    problems.push({ check: "name", message: "Season name is required." });
  }
  const initialPackCount = numberField(form.initialPackCount, SEASON_SETTING_DEFAULTS.initialPackCount, 0);
  const seasonPackCount = numberField(form.seasonPackCount, SEASON_SETTING_DEFAULTS.seasonPackCount, 0);
  if (initialPackCount > seasonPackCount) {
    problems.push({ check: "initialPacks", message: INITIAL_PACKS_ERROR });
  }
  if (form.additionalSets.length === 0 && numberField(form.secondarySeasonPackCount, 0, 0) !== 0) {
    problems.push({ check: "additionalPacks", message: ADDITIONAL_PACKS_ERROR });
  }
  const weekDayError = seasonStartWeekDayError(form, stored);
  if (weekDayError) {
    problems.push({ check: "weekDay", message: weekDayError });
  }
  return problems;
}

// Every check publishing needs, in the order validatePublishForm reports them; Before you can publish lists them all (#688).
function publishFormProblems(form: CreateSeasonFormState, stored?: SeasonDetail): FormProblem[] {
  const problems = draftFormProblems(form, stored);
  if (!form.primarySet) {
    problems.push({ check: "primarySet", message: "Primary deck set is required before publishing." });
  }
  if (!form.seasonStartDate) {
    problems.push({ check: "seasonStartDate", message: "Season start date is required before publishing." });
  }
  if (!form.seasonEndDate) {
    problems.push({ check: "seasonEndDate", message: "Regular season end date is required before publishing." });
  }
  if (!form.playoffStartDate) {
    problems.push({ check: "playoffStartDate", message: "Playoff start date is required before publishing." });
  }
  if (!form.playoffEndDate) {
    problems.push({ check: "playoffEndDate", message: "Playoff end date is required before publishing." });
  }
  const dateErrors = seasonDateErrors(form);
  if (dateErrors.seasonEndDate) {
    problems.push({ check: "seasonOrder", message: dateErrors.seasonEndDate });
  }
  if (dateErrors.playoffStartDate) {
    problems.push({ check: "playoffOrder", message: dateErrors.playoffStartDate });
  }
  if (dateErrors.playoffEndDate) {
    problems.push({ check: "playoffEndOrder", message: dateErrors.playoffEndDate });
  }
  return problems;
}

function validateDraftForm(form: CreateSeasonFormState, stored?: SeasonDetail): string | null {
  return draftFormProblems(form, stored)[0]?.message ?? null;
}

function validatePublishForm(form: CreateSeasonFormState, stored?: SeasonDetail): string | null {
  return publishFormProblems(form, stored)[0]?.message ?? null;
}

function upsertDraft(drafts: SeasonDetail[], savedSeason: SeasonDetail): SeasonDetail[] {
  return [savedSeason, ...drafts.filter((draft) => draft.id !== savedSeason.id)];
}

// A season's rules and the version they were read at (#969).
function rulesOf({ rulesText, rulesUpdatedAt, rulesUpdatedByName, rulesVersion }: SeasonRulesState): SeasonRulesState {
  return { rulesText, rulesUpdatedAt, rulesUpdatedByName, rulesVersion };
}
