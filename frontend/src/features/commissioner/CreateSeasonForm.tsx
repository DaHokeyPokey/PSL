import { ChevronDown, ChevronRight, RefreshCw, Save, Send, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAuthSession } from "../../app/AuthSessionContext";
import { todayDateString } from "../../app/sandboxClock";
import { hasPermission } from "../../auth/permissions";
import { searchSets, SetSearchItem, SetSearchResponse } from "../../api/cards";
import {
  SeasonCreatePayload,
  SeasonDetail,
  WeekDay,
  type CreateSeasonDefaults,
  createSeason,
  deleteSeasonDraft,
  loadAllCommissionerDraftSeasons,
  loadCreateSeasonDefaults,
  publishSeason,
  saveSeasonRules,
  updateSeasonDraft
} from "../../api/seasons";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { playoffFormatSummary } from "../playoffs/playoffFormat";
import { safeSeasonError } from "../seasons/seasonErrors";
import { numberField, SEASON_SETTING_DEFAULTS, seasonDateErrors } from "../seasons/seasonSettings";
import { SeasonRulesEditor } from "./SeasonRulesEditor";

interface CreateSeasonFormState {
  name: string;
  selectedSetId: string;
  selectedSetLabel: string;
  secondarySelectedSetIds: string[];
  secondarySelectedSetLabels: string[];
  secondarySelectedSetId: string;
  secondarySelectedSetLabel: string;
  seasonStartDate: string;
  seasonEndDate: string;
  weekStartDay: WeekDay;
  businessTimezone: string;
  participantLimit: string;
  includeCommissionerAsMember: boolean;
  deckMinimumSize: string;
  initialPackCount: string;
  seasonPackCount: string;
  secondarySeasonPackCount: string;
  maxCopiesPerCard: string;
  playoffStartDate: string;
  playoffEndDate: string;
  playoffSlots: string;
  rulesText: string;
}

const DEFAULT_FORM: CreateSeasonFormState = {
  name: "",
  selectedSetId: "",
  selectedSetLabel: "",
  secondarySelectedSetIds: [],
  secondarySelectedSetLabels: [],
  secondarySelectedSetId: "",
  secondarySelectedSetLabel: "",
  seasonStartDate: "",
  seasonEndDate: "",
  weekStartDay: "saturday",
  businessTimezone: SEASON_SETTING_DEFAULTS.businessTimezone,
  participantLimit: String(SEASON_SETTING_DEFAULTS.participantLimit),
  includeCommissionerAsMember: true,
  deckMinimumSize: String(SEASON_SETTING_DEFAULTS.deckMinimumSize),
  initialPackCount: String(SEASON_SETTING_DEFAULTS.initialPackCount),
  seasonPackCount: String(SEASON_SETTING_DEFAULTS.seasonPackCount),
  secondarySeasonPackCount: String(SEASON_SETTING_DEFAULTS.secondarySeasonPackCount),
  maxCopiesPerCard: "",
  playoffStartDate: "",
  playoffEndDate: "",
  playoffSlots: String(SEASON_SETTING_DEFAULTS.playoffSlots),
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
// The rule rows are the date orders (#727); an ifUnmet row is a pack setting, listed only while the form refuses it.
const PUBLISH_CHECKLIST: Array<{ check: PublishCheck; field: string; kind?: "ifUnmet" | "rule"; label: string }> = [
  { check: "name", field: "Season name", label: "Season name" },
  { check: "primarySet", field: "Primary deck set", label: "Primary deck set" },
  { check: "seasonStartDate", field: "Season start date", label: "Season start date" },
  { check: "weekDay", field: "Season start date", label: "Season starts on its week start day" },
  { check: "seasonEndDate", field: "Regular season end date", label: "Regular season end date" },
  { check: "playoffStartDate", field: "Playoff start date", label: "Playoff start date" },
  { check: "playoffEndDate", field: "Playoff end date", label: "Playoff end date" },
  { check: "initialPacks", field: "Initial pack count", kind: "ifUnmet", label: INITIAL_PACKS_ERROR },
  { check: "additionalPacks", field: "Additional sets", kind: "ifUnmet", label: ADDITIONAL_PACKS_ERROR },
  {
    check: "seasonOrder",
    field: "Regular season end date",
    kind: "rule",
    label: "The season ends on or after its start date."
  },
  {
    check: "playoffOrder",
    field: "Playoff start date",
    kind: "rule",
    label: "Playoffs start after the regular season ends."
  },
  {
    check: "playoffEndOrder",
    field: "Playoff end date",
    kind: "rule",
    label: "Playoffs end on or after their start date."
  }
];
const CHECK_STATUS = {
  done: { icon: "✓", text: "Done: " },
  kept: { icon: "i", text: "Allowed: " },
  needed: { icon: "!", text: "Needed: " },
  rule: { icon: "i", text: "Rule: " }
};

// A draft whose settings saved but whose rules did not: the save failed, with its own safe message (#361).
class RulesNotSavedError extends Error {
  constructor() {
    super("Season settings were saved, but the rules could not be saved. Try again.");
  }
}
const CATCH_UP_START_HELP =
  "This date is in the past. The season opens in catch-up: you can build past weeks, and players can enter past results and Weekly Adds, until you finish catch-up.";
const DATE_INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const PARTICIPANT_LIMIT_OPTIONS = range(4, 12);
const DECK_MINIMUM_SIZE_OPTIONS = ["40", "60", "100"];
const MAX_COPIES_OPTIONS = [
  { label: "Unlimited", value: "" },
  { label: "1", value: "1" },
  { label: "2", value: "2" },
  { label: "3", value: "3" },
  { label: "4", value: "4" }
];
const INITIAL_PACK_OPTIONS = range(6, 10);
const SEASON_PACK_OPTIONS = range(0, 20);
const WEEK_DAY_OPTIONS: WeekDay[] = [
  "saturday",
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday"
];
const CREATE_SEASON_SET_GROUP_SUFFIXES = [" Commander", " Tokens", " Promos", " Extras"];

interface CreateSeasonSetFilterGroup {
  groupName: string;
  kind: "group";
  sets: SetSearchItem[];
}

interface CreateSeasonSetFilterSet {
  kind: "set";
  set: SetSearchItem;
}

type CreateSeasonSetFilterItem = CreateSeasonSetFilterGroup | CreateSeasonSetFilterSet;

// onSeasonsChange: told after a publish, which can move the dashboard's focus to the new season (#724).
export function CreateSeasonForm({ onSeasonsChange }: { onSeasonsChange: () => void }) {
  const session = useAuthSession();
  const navigate = useNavigate();
  const [form, setForm] = useState<CreateSeasonFormState>(DEFAULT_FORM);
  const activeDraftIdRef = useRef<string | null>(null);
  // Fields the commissioner has set since the form started; defaults that arrive late leave them alone (#869).
  const editedFieldsRef = useRef(new Set<keyof CreateSeasonFormState>());
  const [drafts, setDrafts] = useState<SeasonDetail[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [activeDraftName, setActiveDraftName] = useState<string | null>(null);
  const [createDefaults, setCreateDefaults] = useState<CreateSeasonDefaults | null>(null);
  // For a reset: its confirm step can have opened before the defaults were in (#869).
  const createDefaultsRef = useRef<CreateSeasonDefaults | null>(null);
  const [hasEditedPlayoffStartDate, setHasEditedPlayoffStartDate] = useState(false);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [primarySetSearchQuery, setPrimarySetSearchQuery] = useState("");
  const [primarySetSearchResults, setPrimarySetSearchResults] = useState<SetSearchResponse | null>(null);
  const [secondarySetSearchQuery, setSecondarySetSearchQuery] = useState("");
  const [secondarySetSearchResults, setSecondarySetSearchResults] = useState<SetSearchResponse | null>(null);
  const [openSetPicker, setOpenSetPicker] = useState<"primary" | "secondary" | null>(null);
  const [expandedPrimarySetGroups, setExpandedPrimarySetGroups] = useState<string[]>([]);
  const [expandedSecondarySetGroups, setExpandedSecondarySetGroups] = useState<string[]>([]);
  const [isLoadingDefaults, setIsLoadingDefaults] = useState(true);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isDeletingDraft, setIsDeletingDraft] = useState(false);
  const [isSearchingPrimarySets, setIsSearchingPrimarySets] = useState(false);
  const [isSearchingSecondarySets, setIsSearchingSecondarySets] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [publishedPath, setPublishedPath] = useState<string | null>(null);
  const { confirmAction, confirmElements } = useConfirmAction();
  const publishChecklistId = useId();
  const activeDraft = drafts.find((draft) => draft.id === activeDraftId);
  // The form differs from the loaded draft, or from a new form; leaving with edits warns (#361).
  const isFormDirty =
    JSON.stringify(form) !==
    JSON.stringify(activeDraft ? formFromSeason(activeDraft) : formWithCreateDefaults(createDefaults));
  const leaveWarning = useUnsavedChangesWarning(isFormDirty, "this form");
  const canPublishSeason =
    session.status === "authenticated" &&
    hasPermission(session.user.permissions, "season_lifecycle.write");
  const dateErrors = seasonDateErrors(form);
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
          setDraftError("Saved drafts could not be loaded.");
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
    if (openSetPicker !== "primary") {
      return;
    }

    let isMounted = true;
    setIsSearchingPrimarySets(true);
    void searchSets({ query: primarySetSearchQuery, limit: 50 })
      .then((response) => {
        if (isMounted) {
          setPrimarySetSearchResults(response);
        }
      })
      .catch((caught) => {
        void caught;
        if (isMounted) {
          setError("We could not search Magic sets.");
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsSearchingPrimarySets(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [openSetPicker, primarySetSearchQuery]);

  useEffect(() => {
    if (openSetPicker !== "secondary") {
      return;
    }

    let isMounted = true;
    setIsSearchingSecondarySets(true);
    void searchSets({ query: secondarySetSearchQuery, limit: 50 })
      .then((response) => {
        if (isMounted) {
          setSecondarySetSearchResults(response);
        }
      })
      .catch((caught) => {
        void caught;
        if (isMounted) {
          setError("We could not search Magic sets.");
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsSearchingSecondarySets(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [openSetPicker, secondarySetSearchQuery]);

  function updateField<K extends keyof CreateSeasonFormState>(
    field: K,
    value: CreateSeasonFormState[K]
  ) {
    editedFieldsRef.current.add(field);
    setForm((current) => ({ ...current, [field]: value }));
  }

  function handleSeasonEndDateChange(value: string) {
    setForm((current) => ({
      ...current,
      seasonEndDate: value,
      playoffStartDate:
        hasEditedPlayoffStartDate || !value
          ? current.playoffStartDate
          : nextDateInputValue(value) ?? current.playoffStartDate
    }));
  }

  function handlePlayoffStartDateChange(value: string) {
    setHasEditedPlayoffStartDate(true);
    updateField("playoffStartDate", value);
  }

  function resetFormState() {
    activeDraftIdRef.current = null;
    editedFieldsRef.current.clear();
    setActiveDraftId(null);
    setActiveDraftName(null);
    setSelectedDraftId("");
    setHasEditedPlayoffStartDate(false);
    setForm(formWithCreateDefaults(createDefaultsRef.current));
    setPrimarySetSearchQuery("");
    setPrimarySetSearchResults(null);
    setSecondarySetSearchQuery("");
    setSecondarySetSearchResults(null);
    setOpenSetPicker(null);
    setExpandedPrimarySetGroups([]);
    setExpandedSecondarySetGroups([]);
  }

  // Throws RulesNotSavedError when the draft's settings saved but its rules did not; the form keeps its edits for a retry.
  async function persistDraft(draftId = activeDraftId): Promise<SeasonDetail> {
    const payload = toPayload(form);
    if (draftId === null) {
      return await createSeason(payload);
    }
    const savedSeason = await updateSeasonDraft(draftId, payload);
    // A saved draft's rules have their own endpoint, which keeps every version.
    if (form.rulesText === (savedSeason.rulesText ?? "")) {
      return savedSeason;
    }
    try {
      return { ...savedSeason, ...(await saveSeasonRules(draftId, form.rulesText)) };
    } catch {
      setDrafts((current) => upsertDraft(current, savedSeason));
      throw new RulesNotSavedError();
    }
  }

  // Opens a loaded draft, or the one just saved (#727), in the form.
  function openDraft(draft: SeasonDetail) {
    activeDraftIdRef.current = draft.id;
    setActiveDraftId(draft.id);
    setActiveDraftName(draft.name);
    setSelectedDraftId("");
    setForm(formFromSeason(draft));
    setPrimarySetSearchQuery("");
    setPrimarySetSearchResults(null);
    setSecondarySetSearchQuery("");
    setSecondarySetSearchResults(null);
    setOpenSetPicker(null);
    setExpandedPrimarySetGroups([]);
    setExpandedSecondarySetGroups([]);
    setError(null);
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
          setHasEditedPlayoffStartDate(false);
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

  function handleSelectPrimarySet(set: SetSearchItem) {
    const label = `${set.name} (${set.code.toUpperCase()})`;
    setForm((current) => ({
      ...current,
      selectedSetId: set.id,
      selectedSetLabel: label
    }));
    setOpenSetPicker(null);
  }

  function toggleSecondarySet(set: SetSearchItem) {
    const label = `${set.name} (${set.code.toUpperCase()})`;
    setForm((current) => {
      const isSelected = current.secondarySelectedSetIds.includes(set.id);
      const nextIds = isSelected
        ? current.secondarySelectedSetIds.filter((id) => id !== set.id)
        : [...current.secondarySelectedSetIds, set.id];
      const nextLabels = isSelected
        ? current.secondarySelectedSetLabels.filter((currentLabel) => currentLabel !== label)
        : [...current.secondarySelectedSetLabels, label];
      return {
        ...current,
        secondarySelectedSetId: nextIds[0] ?? "",
        secondarySelectedSetIds: nextIds,
        secondarySelectedSetLabel: nextLabels[0] ?? "",
        secondarySelectedSetLabels: nextLabels,
        secondarySeasonPackCount: nextIds.length > 0 ? current.secondarySeasonPackCount : "0"
      };
    });
  }

  function toggleSecondarySetGroup(sets: SetSearchItem[]) {
    setForm((current) => {
      const groupIsSelected = sets.every((set) => current.secondarySelectedSetIds.includes(set.id));
      const nextIds = groupIsSelected
        ? current.secondarySelectedSetIds.filter((id) => sets.every((set) => set.id !== id))
        : [
            ...current.secondarySelectedSetIds,
            ...sets.filter((set) => !current.secondarySelectedSetIds.includes(set.id)).map((set) => set.id)
          ];
      const groupLabels = sets.map((set) => `${set.name} (${set.code.toUpperCase()})`);
      const nextLabels = groupIsSelected
        ? current.secondarySelectedSetLabels.filter((label) => !groupLabels.includes(label))
        : [
            ...current.secondarySelectedSetLabels,
            ...groupLabels.filter((label) => !current.secondarySelectedSetLabels.includes(label))
          ];
      return {
        ...current,
        secondarySelectedSetId: nextIds[0] ?? "",
        secondarySelectedSetIds: nextIds,
        secondarySelectedSetLabel: nextLabels[0] ?? "",
        secondarySelectedSetLabels: nextLabels,
        secondarySeasonPackCount: nextIds.length > 0 ? current.secondarySeasonPackCount : "0"
      };
    });
  }

  function toggleExpandedPrimarySetGroup(groupName: string) {
    setExpandedPrimarySetGroups((current) => toggleValue(current, groupName));
  }

  function toggleExpandedSecondarySetGroup(groupName: string) {
    setExpandedSecondarySetGroups((current) => toggleValue(current, groupName));
  }

  function clearSecondarySet() {
    setForm((current) => ({
      ...current,
      secondarySelectedSetIds: [],
      secondarySelectedSetLabels: [],
      secondarySelectedSetId: "",
      secondarySelectedSetLabel: "",
      secondarySeasonPackCount: "0"
    }));
    setSecondarySetSearchQuery("");
    setSecondarySetSearchResults(null);
    setOpenSetPicker(null);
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
    const wrongDate = event.currentTarget.querySelector<HTMLElement>('[type="date"][aria-invalid="true"]');
    if (wrongDate) {
      setOpenSetPicker(null);
      wrongDate.focus();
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
          setActiveDraftName(savedSeason.name);
          const publishedSeason = await publishSeason(savedSeason.id);
          setDrafts((current) => current.filter((draft) => draft.id !== savedSeason.id));
          resetFormState();
          onSeasonsChange();
          // A season starting today publishes straight to active, which only the Dashboard shows.
          setPublishedPath(publishedSeason.status === "active" ? "/commissioner" : "/commissioner/upcoming-seasons");
          return null;
        } catch (caught) {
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

  return (
    <div className="psl-create-season-workspace">
      <form className="psl-commissioner-panel psl-create-season-form" onSubmit={handleSaveDraft}>
        <div className="psl-create-season-command-bar">
          <div>
            <p className="heading">Season draft</p>
            <p className="psl-create-season-command-title">
              {activeDraftName ? activeDraftName : "New season setup"}
            </p>
          </div>
          <p>Configure the league, sets, schedule dates, deck rules, and playoff settings before publishing.</p>
          <div className="buttons psl-create-season-command-actions">
            <button className="button psl-vault-action-button" disabled={isSaveOff} type="submit">
              <Save aria-hidden="true" size={16} />
              <span>{isSaving ? "Saving" : "Save draft"}</span>
            </button>
            <button
              aria-describedby={publishChecklistId}
              className="button psl-vault-action-button"
              disabled={isSaveOff || !canPublishSeason || !isFormReadyToPublish}
              onClick={handleSaveAndPublish}
              type="button"
            >
              <Send aria-hidden="true" size={16} />
              <span>{isPublishing ? "Publishing" : "Save and publish"}</span>
            </button>
            <button
              className="button psl-vault-action-button"
              disabled={isBusy}
              onClick={confirmClearDraftForm}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={16} />
              <span>Clear draft</span>
            </button>
          </div>
        </div>
        <div className="psl-create-season-layout">
          <aside className="psl-create-season-draft-rail" aria-label="Draft controls">
            <div className="psl-create-season-heading">
              <div className="psl-create-season-draft-controls">
                <label className="field">
                  <span className="label">Saved drafts</span>
                  <span className="control">
                    <span className="select is-fullwidth">
                      <select
                        disabled={isLoadingDrafts || drafts.length === 0 || isBusy}
                        onChange={(event) => setSelectedDraftId(event.target.value)}
                        value={selectedDraftId}
                      >
                        {isLoadingDrafts ? <option value="">Loading drafts</option> : null}
                        {!isLoadingDrafts ? <option value="">---</option> : null}
                        {!isLoadingDrafts && drafts.length > 0
                          ? drafts.map((draft) => (
                              <option key={draft.id} value={draft.id}>
                                {draft.name}
                              </option>
                            ))
                          : null}
                      </select>
                    </span>
                  </span>
                </label>
                <div className="buttons psl-create-season-draft-actions">
                  <button
                    className="button is-small psl-vault-action-button psl-create-season-draft-action-button"
                    disabled={!selectedDraftId || isLoadingDrafts || isBusy}
                    onClick={handleLoadSelectedDraft}
                    type="button"
                  >
                    <RefreshCw aria-hidden="true" size={15} />
                    <span>Load</span>
                  </button>
                  <button
                    className="button is-small psl-vault-action-button psl-create-season-draft-action-button"
                    disabled={!selectedDraftId || isLoadingDrafts || isBusy}
                    onClick={openDeleteSelectedDraft}
                    type="button"
                  >
                    <Trash2 aria-hidden="true" size={15} />
                    <span>Delete</span>
                  </button>
                </div>
                {draftError ? <p className="help is-danger">{draftError}</p> : null}
              </div>
            </div>

            <PublishChecklist
              canPublish={canPublishSeason}
              id={publishChecklistId}
              onGo={() => setOpenSetPicker(null)}
              unmetChecks={unmetPublishChecks}
              weekDay={seasonStartWeekDay(form, activeDraft)}
            />

            <div className="psl-create-season-publish-panel">
              <p className="heading">Draft status</p>
              <p>{activeDraftName ? "Editing a saved draft" : "New season draft"}</p>
            </div>
          </aside>

          <div className="psl-create-season-main">
            {error ? <div className="notification is-danger is-light">{error}</div> : null}
            {!error && publishReadinessError ? (
              <div className="notification is-danger is-light">{publishReadinessError}</div>
            ) : null}
            {activeDraftName ? (
              <p className="psl-create-season-editing-indicator">Editing draft: {activeDraftName}</p>
            ) : null}

            <fieldset className="psl-create-season-stage psl-create-season-stage-season">
              <legend>Season</legend>
              <div className="psl-create-season-row-grid psl-create-season-season-grid">
                <label className="field psl-create-season-field psl-create-season-span-6">
                  <RequiredLabel required>Season name</RequiredLabel>
                  <span className="control">
                    <input
                      aria-label="Season name"
                      className="input"
                      onChange={(event) => updateField("name", event.target.value)}
                      required
                      type="text"
                      value={form.name}
                    />
                  </span>
                </label>
                <SelectField
                  className="psl-create-season-span-3"
                  label="Participant limit"
                  onChange={(value) => updateField("participantLimit", value)}
                  options={PARTICIPANT_LIMIT_OPTIONS}
                  value={form.participantLimit}
                />
                <label className="field psl-create-season-field psl-create-season-span-3 psl-create-season-toggle-field">
                  <span className="label">Commissioner</span>
                  <span className="control">
                    <span className="psl-create-season-toggle-control">
                      <input
                        aria-label="Include Commissioner as Member"
                        checked={form.includeCommissionerAsMember}
                        onChange={(event) =>
                          updateField("includeCommissionerAsMember", event.target.checked)
                        }
                        type="checkbox"
                      />
                      <span>Include Commissioner as Member</span>
                    </span>
                  </span>
                </label>
              </div>
            </fieldset>

            <fieldset className="psl-create-season-stage psl-create-season-stage-sets">
              <legend>Sets</legend>
              <div className="psl-create-season-row-grid psl-create-season-set-grid">
                <SetPicker
                  className="psl-create-season-span-6"
                  isSearching={isSearchingPrimarySets}
                  label="Primary deck set"
                  mode="single"
                  required
                  expandedGroups={expandedPrimarySetGroups}
                  isOpen={openSetPicker === "primary"}
                  onQueryChange={setPrimarySetSearchQuery}
                  onSelect={handleSelectPrimarySet}
                  onToggle={() => setOpenSetPicker((current) => (current === "primary" ? null : "primary"))}
                  onToggleExpandedGroup={toggleExpandedPrimarySetGroup}
                  query={primarySetSearchQuery}
                  results={primarySetSearchResults}
                  selectedIds={form.selectedSetId ? [form.selectedSetId] : []}
                  selectedLabel={form.selectedSetLabel}
                />
                <SetPicker
                  className="psl-create-season-span-6"
                  isSearching={isSearchingSecondarySets}
                  label="Additional sets"
                  mode="multiple"
                  onClear={clearSecondarySet}
                  expandedGroups={expandedSecondarySetGroups}
                  isOpen={openSetPicker === "secondary"}
                  onQueryChange={setSecondarySetSearchQuery}
                  onSelect={toggleSecondarySet}
                  onToggle={() => setOpenSetPicker((current) => (current === "secondary" ? null : "secondary"))}
                  onToggleExpandedGroup={toggleExpandedSecondarySetGroup}
                  onToggleGroup={toggleSecondarySetGroup}
                  query={secondarySetSearchQuery}
                  results={secondarySetSearchResults}
                  selectedIds={form.secondarySelectedSetIds}
                  selectedLabel={additionalSetSummary(form.secondarySelectedSetLabels)}
                />
              </div>
            </fieldset>

            <fieldset className="psl-create-season-stage psl-create-season-stage-calendar">
              <legend>Calendar</legend>
              <div className="psl-create-season-row-grid psl-create-season-three-column-grid">
                <DateField
                  className="psl-create-season-span-4"
                  help={
                    form.seasonStartDate && form.seasonStartDate < todayDateString() ? CATCH_UP_START_HELP : undefined
                  }
                  label="Season start date"
                  onChange={(value) => updateField("seasonStartDate", value)}
                  required
                  value={form.seasonStartDate}
                />
                <DateField
                  className="psl-create-season-span-4"
                  error={dateErrors.seasonEndDate}
                  label="Regular season end date"
                  onChange={handleSeasonEndDateChange}
                  required
                  value={form.seasonEndDate}
                />
                <SelectField
                  className="psl-create-season-span-4"
                  label="Week starts on"
                  onChange={(value) => updateField("weekStartDay", value as WeekDay)}
                  options={WEEK_DAY_OPTIONS.map((day) => ({ label: titleCase(day), value: day }))}
                  required
                  value={form.weekStartDay}
                />
              </div>
            </fieldset>

            <fieldset className="psl-create-season-stage psl-create-season-stage-decks">
              <legend>Decks and Packs</legend>
              <div className="psl-create-season-row-grid psl-create-season-decks-grid">
                <SelectField
                  className="psl-create-season-span-3"
                  label="Deck minimum size"
                  onChange={(value) => updateField("deckMinimumSize", value)}
                  options={DECK_MINIMUM_SIZE_OPTIONS}
                  value={form.deckMinimumSize}
                />
                <SelectField
                  className="psl-create-season-span-3"
                  label="Max copies per card"
                  onChange={(value) => updateField("maxCopiesPerCard", value)}
                  options={MAX_COPIES_OPTIONS}
                  value={form.maxCopiesPerCard}
                />
                <SelectField
                  className="psl-create-season-span-3"
                  label="Initial pack count"
                  onChange={(value) => updateField("initialPackCount", value)}
                  options={INITIAL_PACK_OPTIONS}
                  value={form.initialPackCount}
                />
                <SelectField
                  className="psl-create-season-span-3"
                  help="Include 1 pack per bye week."
                  label="Season packs"
                  onChange={(value) => updateField("seasonPackCount", value)}
                  options={SEASON_PACK_OPTIONS}
                  value={form.seasonPackCount}
                />
                <SelectField
                  className="psl-create-season-span-3"
                  disabled={form.secondarySelectedSetIds.length === 0}
                  label="Additional set packs"
                  onChange={(value) => updateField("secondarySeasonPackCount", value)}
                  options={SEASON_PACK_OPTIONS}
                  value={form.secondarySelectedSetIds.length > 0 ? form.secondarySeasonPackCount : "0"}
                />
              </div>
            </fieldset>

            <fieldset className="psl-create-season-stage psl-create-season-stage-playoffs">
              <legend>Playoffs</legend>
              <div className="psl-create-season-row-grid psl-create-season-three-column-grid">
                <DateField
                  className="psl-create-season-span-4"
                  error={dateErrors.playoffStartDate}
                  label="Playoff start date"
                  onChange={handlePlayoffStartDateChange}
                  required
                  value={form.playoffStartDate}
                />
                <DateField
                  className="psl-create-season-span-4"
                  error={dateErrors.playoffEndDate}
                  label="Playoff end date"
                  onChange={(value) => updateField("playoffEndDate", value)}
                  required
                  value={form.playoffEndDate}
                />
                <div className="field psl-create-season-field psl-create-season-span-4">
                  <span className="label">Playoff format</span>
                  <p>{playoffFormatSummary(numberField(form.participantLimit, SEASON_SETTING_DEFAULTS.participantLimit))}</p>
                </div>
              </div>
            </fieldset>

            <fieldset className="psl-create-season-stage">
              <legend>Rules</legend>
              <SeasonRulesEditor
                excludeSeasonId={activeDraftId ?? undefined}
                // A new mount per draft, so a copy still loading for the last one is dropped.
                key={activeDraftId ?? "new"}
                onChange={(value) => updateField("rulesText", value)}
                value={form.rulesText}
              />
            </fieldset>
          </div>
        </div>
      </form>
      {confirmElements}
      {leaveWarning}
    </div>
  );
}

function PublishChecklist({
  canPublish,
  id,
  onGo,
  unmetChecks,
  weekDay
}: {
  canPublish: boolean;
  id: string;
  // Runs before Go moves focus, so nothing open covers the field.
  onGo: () => void;
  unmetChecks: PublishCheck[];
  weekDay: ReturnType<typeof seasonStartWeekDay>;
}) {
  const headingId = useId();
  const rows = PUBLISH_CHECKLIST.filter((row) => row.kind !== "ifUnmet" || unmetChecks.includes(row.check));
  const left = rows.filter((row) => unmetChecks.includes(row.check)).length;

  return (
    <section
      aria-labelledby={headingId}
      className="psl-create-season-publish-panel psl-create-season-publish-checklist"
      id={id}
    >
      <div className="psl-create-season-publish-checklist-head">
        <p className="heading" id={headingId}>
          Before you can publish
        </p>
        {canPublish ? <small>{left} left</small> : null}
      </div>
      {canPublish ? (
        <ul>
          {rows.map((row) => {
            const isUnmet = unmetChecks.includes(row.check);
            const status = checklistRowStatus(row, isUnmet, weekDay);
            return (
              <li className={`is-${status}`} key={row.check}>
                <span aria-hidden="true" className="psl-create-season-check-icon">
                  {CHECK_STATUS[status].icon}
                </span>
                <span className="is-sr-only">{CHECK_STATUS[status].text}</span>
                <span>{status === "kept" ? "Starts off its week start day, kept as saved" : row.label}</span>
                {isUnmet ? (
                  <button
                    aria-label={`Go to ${row.field}`}
                    className="button psl-create-season-check-go"
                    onClick={(event) => {
                      onGo();
                      // Every field's control carries its label as aria-label.
                      event.currentTarget.form?.querySelector<HTMLElement>(`[aria-label="${row.field}"]`)?.focus();
                    }}
                    type="button"
                  >
                    Go <span aria-hidden="true">›</span>
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p>You need the Season lifecycle permission to publish.</p>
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
  return row.kind === "rule" || (row.check === "weekDay" && weekDay === "blank") ? "rule" : "done";
}

function DateField({
  className = "",
  error,
  help,
  label,
  onChange,
  required = false,
  value
}: {
  className?: string;
  error?: string;
  help?: string;
  label: string;
  onChange: (value: string) => void;
  required?: boolean;
  value: string;
}) {
  const helpId = useId();
  const errorId = useId();
  return (
    <label className={`field psl-create-season-field ${className}`.trim()}>
      <RequiredLabel required={required}>{label}</RequiredLabel>
      <span className="control">
        <input
          aria-describedby={[help && helpId, error && errorId].filter(Boolean).join(" ") || undefined}
          aria-invalid={error ? true : undefined}
          aria-label={label}
          className="input"
          onChange={(event) => onChange(event.target.value)}
          type="date"
          value={value}
        />
      </span>
      {help ? (
        <span className="help" id={helpId}>
          {help}
        </span>
      ) : null}
      {error ? (
        <span className="help is-danger" id={errorId}>
          {error}
        </span>
      ) : null}
    </label>
  );
}

function SelectField({
  className = "",
  disabled = false,
  help,
  label,
  onChange,
  options,
  required = false,
  value
}: {
  className?: string;
  disabled?: boolean;
  help?: string;
  label: string;
  onChange: (value: string) => void;
  options: Array<string | { label: string; value: string }>;
  required?: boolean;
  value: string;
}) {
  const helpId = useId();
  return (
    <label className={`field psl-create-season-field psl-create-season-select-field ${className}`.trim()}>
      <RequiredLabel required={required}>{label}</RequiredLabel>
      <span className="control">
        <span className="select is-fullwidth">
          <select
            aria-describedby={help ? helpId : undefined}
            aria-label={label}
            disabled={disabled}
            onChange={(event) => onChange(event.target.value)}
            value={value}
          >
            {options.map((option) => {
              const optionValue = typeof option === "string" ? option : option.value;
              const optionLabel = typeof option === "string" ? option : option.label;
              return (
                <option key={optionValue || optionLabel} value={optionValue}>
                  {optionLabel}
                </option>
              );
            })}
          </select>
        </span>
      </span>
      {/* A span, not a p: a label holds only phrasing content. */}
      {help ? (
        <span className="help" id={helpId}>
          {help}
        </span>
      ) : null}
    </label>
  );
}

function SetPicker({
  className = "",
  expandedGroups,
  isOpen,
  isSearching,
  label,
  mode,
  onClear,
  onQueryChange,
  required = false,
  onSelect,
  onToggle,
  onToggleExpandedGroup,
  onToggleGroup,
  query,
  results,
  selectedIds,
  selectedLabel
}: {
  className?: string;
  expandedGroups: string[];
  isOpen: boolean;
  isSearching: boolean;
  label: string;
  mode: "single" | "multiple";
  onClear?: () => void;
  onQueryChange: (value: string) => void;
  required?: boolean;
  onSelect: (set: SetSearchItem) => void;
  onToggle: () => void;
  onToggleExpandedGroup: (groupName: string) => void;
  onToggleGroup?: (sets: SetSearchItem[]) => void;
  query: string;
  results: SetSearchResponse | null;
  selectedIds: string[];
  selectedLabel: string;
}) {
  const visibleSets = results?.items ?? [];
  const setFilterItems = groupCreateSeasonSetFilterItems(visibleSets);
  const selectionLabel = selectedLabel || "Select set";
  const modeTagId = useId();

  return (
    <div className={`field psl-create-season-field psl-create-season-set-picker ${className}`.trim()}>
      <div className="psl-create-season-set-picker-label">
        <RequiredLabel required={required}>{label}</RequiredLabel>
      </div>
      {/* The menu opens from the picker alone, above the mode tag. */}
      <div className="psl-filter-dropdown">
        <button
          aria-describedby={modeTagId}
          aria-expanded={isOpen}
          aria-label={label}
          className="button psl-filter-dropdown-trigger psl-create-season-set-trigger"
          onClick={onToggle}
          type="button"
        >
          <span>{selectionLabel}</span>
          <ChevronDown aria-hidden="true" size={14} />
        </button>
        {isOpen ? (
          <div className="psl-filter-dropdown-menu psl-create-season-set-menu">
            <div className="control psl-set-filter-search">
              <input
                aria-label={`Filter ${label.toLowerCase()} sets`}
                className="input"
                onChange={(event) => onQueryChange(event.target.value)}
                onKeyDown={(event) => {
                  // Enter only filters here; left alone it submits the form and saves the draft.
                  if (event.key === "Enter") {
                    event.preventDefault();
                  }
                }}
                placeholder="Filter sets"
                type="search"
                value={query}
              />
            </div>
            {onClear && selectedLabel ? (
              <button className="button psl-filter-clear-option" onClick={onClear} type="button">
                Clear selected
              </button>
            ) : null}
            <div className="psl-filter-option-list psl-create-season-set-option-list">
              {isSearching ? <p className="psl-filter-empty">Loading sets...</p> : null}
              {!isSearching && visibleSets.length === 0 ? (
                <p className="psl-filter-empty">No sets found.</p>
              ) : null}
              {!isSearching
                ? setFilterItems.map((item) =>
                    item.kind === "group" ? (
                      <CreateSeasonSetFilterGroup
                        expanded={expandedGroups.includes(item.groupName)}
                        groupName={item.groupName}
                        key={item.groupName}
                        mode={mode}
                        onToggleExpanded={() => onToggleExpandedGroup(item.groupName)}
                        onToggleGroup={mode === "multiple" && onToggleGroup ? () => onToggleGroup(item.sets) : undefined}
                        onToggleSet={onSelect}
                        selectedIds={selectedIds}
                        sets={item.sets}
                      />
                    ) : (
                      <CreateSeasonSetFilterOption
                        key={item.set.id}
                        onToggle={() => onSelect(item.set)}
                        selected={selectedIds.includes(item.set.id)}
                        set={item.set}
                      />
                    )
                  )
                : null}
            </div>
          </div>
        ) : null}
      </div>
      {/* Under the picker, apart from its name and the stage number (#688). */}
      <span className="help" id={modeTagId}>
        {mode === "single" ? "Pick one" : "Pick any"}
      </span>
    </div>
  );
}

function CreateSeasonSetFilterGroup({
  expanded,
  groupName,
  mode,
  onToggleExpanded,
  onToggleGroup,
  onToggleSet,
  selectedIds,
  sets
}: {
  expanded: boolean;
  groupName: string;
  mode: "single" | "multiple";
  onToggleExpanded: () => void;
  onToggleGroup?: () => void;
  onToggleSet: (set: SetSearchItem) => void;
  selectedIds: string[];
  sets: SetSearchItem[];
}) {
  const groupIsSelected = sets.every((set) => selectedIds.includes(set.id));
  const ExpandIcon = expanded ? ChevronDown : ChevronRight;

  return (
    <div className="psl-set-filter-group">
      <div className="psl-set-filter-group-header">
        {mode === "multiple" && onToggleGroup ? (
          <label className="psl-filter-option psl-set-filter-group-option">
            <input checked={groupIsSelected} onChange={onToggleGroup} type="checkbox" />
            <span>{groupName}</span>
          </label>
        ) : (
          <div className="psl-filter-option psl-set-filter-group-option psl-create-season-set-group-label">
            <span>{groupName}</span>
          </div>
        )}
        <button
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${groupName} sets`}
          className="button psl-set-filter-expand"
          onClick={onToggleExpanded}
          type="button"
        >
          <ExpandIcon aria-hidden="true" size={15} />
        </button>
      </div>
      {expanded ? (
        <div className="psl-set-filter-children">
          {sets.map((set) => (
            <CreateSeasonSetFilterOption
              key={set.id}
              onToggle={() => onToggleSet(set)}
              selected={selectedIds.includes(set.id)}
              set={set}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CreateSeasonSetFilterOption({
  onToggle,
  selected,
  set
}: {
  onToggle: () => void;
  selected: boolean;
  set: SetSearchItem;
}) {
  return (
    <label className="psl-filter-option">
      <input checked={selected} onChange={onToggle} type="checkbox" />
      <span>
        {set.name} ({set.code.toUpperCase()})
      </span>
    </label>
  );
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
  const additionalSetIds = season.additionalSelectedSetIds;
  const additionalSetLabels = season.additionalSelectedSets.map(
    (set) => `${set.name} (${set.code.toUpperCase()})`
  );
  return {
    name: season.name,
    selectedSetId: season.selectedSetId ?? "",
    selectedSetLabel: setLabel(season),
    secondarySelectedSetId: additionalSetIds[0] ?? "",
    secondarySelectedSetIds: additionalSetIds,
    secondarySelectedSetLabel: additionalSetLabels[0] ?? "",
    secondarySelectedSetLabels: additionalSetLabels,
    seasonStartDate: season.seasonStartDate ?? "",
    seasonEndDate: season.seasonEndDate ?? "",
    weekStartDay: season.weekStartDay,
    businessTimezone: season.businessTimezone,
    participantLimit: String(season.participantLimit),
    includeCommissionerAsMember: season.includeCommissionerAsMember,
    deckMinimumSize: String(season.deckMinimumSize),
    initialPackCount: String(season.initialPackCount),
    seasonPackCount: String(season.seasonPackCount),
    secondarySeasonPackCount: String(season.secondarySeasonPackCount),
    maxCopiesPerCard: season.maxCopiesPerCard === null ? "" : String(season.maxCopiesPerCard),
    playoffStartDate: season.playoffStartDate ?? "",
    playoffEndDate: season.playoffEndDate ?? "",
    playoffSlots: String(season.playoffSlots),
    rulesText: season.rulesText ?? ""
  };
}

function toPayload(form: CreateSeasonFormState): SeasonCreatePayload {
  return {
    name: form.name,
    selectedSetId: form.selectedSetId || null,
    secondarySelectedSetId: form.secondarySelectedSetIds[0] ?? null,
    additionalSelectedSetIds: form.secondarySelectedSetIds,
    seasonStartDate: form.seasonStartDate || null,
    weekStartDay: form.weekStartDay,
    businessTimezone: form.businessTimezone,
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
      form.secondarySelectedSetIds.length > 0
        ? numberField(form.secondarySeasonPackCount, SEASON_SETTING_DEFAULTS.secondarySeasonPackCount, 0)
        : 0,
    maxCopiesPerCard: form.maxCopiesPerCard.trim() ? numberField(form.maxCopiesPerCard, 1) : null,
    rulesText: form.rulesText
  };
}

function RequiredLabel({ children, required = false }: { children: ReactNode; required?: boolean }) {
  return (
    <span className="label">
      {children}
      {required ? (
        <span aria-hidden="true" className="psl-create-season-required-marker">
          *
        </span>
      ) : null}
    </span>
  );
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
  if (form.secondarySelectedSetIds.length === 0 && numberField(form.secondarySeasonPackCount, 0, 0) !== 0) {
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
  if (!form.selectedSetId) {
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

function setLabel(season: SeasonDetail): string {
  return season.selectedSet
    ? `${season.selectedSet.name} (${season.selectedSet.code.toUpperCase()})`
    : "";
}

function additionalSetSummary(labels: string[]): string {
  if (labels.length === 0) {
    return "";
  }
  if (labels.length === 1) {
    return labels[0];
  }
  return `${labels.length} sets selected`;
}

function groupCreateSeasonSetFilterItems(sets: SetSearchItem[]): CreateSeasonSetFilterItem[] {
  const setNames = new Set(sets.map((set) => set.name));
  const setsByGroup = new Map<string, SetSearchItem[]>();
  for (const set of sets) {
    const groupName = createSeasonSetGroupName(set.name, setNames);
    setsByGroup.set(groupName, [...(setsByGroup.get(groupName) ?? []), set]);
  }

  const emittedGroups = new Set<string>();
  const items: CreateSeasonSetFilterItem[] = [];
  for (const set of sets) {
    const groupName = createSeasonSetGroupName(set.name, setNames);
    const groupedSets = setsByGroup.get(groupName) ?? [set];
    if (groupedSets.length > 1) {
      if (!emittedGroups.has(groupName)) {
        items.push({ groupName, kind: "group", sets: groupedSets });
        emittedGroups.add(groupName);
      }
      continue;
    }

    items.push({ kind: "set", set });
  }

  return items;
}

function createSeasonSetGroupName(name: string, setNames: Set<string>): string {
  const separatorIndex = name.indexOf(":");
  if (separatorIndex <= 0) {
    for (const suffix of CREATE_SEASON_SET_GROUP_SUFFIXES) {
      if (name.endsWith(suffix)) {
        const baseName = name.slice(0, -suffix.length).trim();
        if (setNames.has(baseName)) {
          return baseName;
        }
      }
    }

    return name;
  }

  return name.slice(0, separatorIndex).trim();
}

function toggleValue(values: string[], value: string): string[] {
  return values.includes(value)
    ? values.filter((currentValue) => currentValue !== value)
    : [...values, value];
}

function upsertDraft(drafts: SeasonDetail[], savedSeason: SeasonDetail): SeasonDetail[] {
  return [savedSeason, ...drafts.filter((draft) => draft.id !== savedSeason.id)];
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function range(start: number, end: number): string[] {
  const values: string[] = [];
  for (let value = start; value <= end; value += 1) {
    values.push(String(value));
  }
  return values;
}
