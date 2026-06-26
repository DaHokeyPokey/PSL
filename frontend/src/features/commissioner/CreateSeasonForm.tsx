import { ChevronDown, RefreshCw, Save, Send, Trash2 } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";

import { useAuthSession } from "../../app/AuthSessionContext";
import { hasPermission } from "../../auth/permissions";
import { searchSets, SetSearchItem, SetSearchResponse } from "../../api/cards";
import {
  SeasonCreatePayload,
  SeasonDetail,
  WeekDay,
  type CreateSeasonDefaults,
  createSeason,
  deleteSeasonDraft,
  listCommissionerDraftSeasons,
  loadCreateSeasonDefaults,
  publishSeason,
  updateSeasonDraft
} from "../../api/seasons";
import { ToastNotification } from "../../components/ToastNotification";
import { safeSeasonError } from "../seasons/seasonErrors";

interface CreateSeasonFormState {
  name: string;
  selectedSetId: string;
  selectedSetLabel: string;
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
}

const DEFAULT_FORM: CreateSeasonFormState = {
  name: "",
  selectedSetId: "",
  selectedSetLabel: "",
  secondarySelectedSetId: "",
  secondarySelectedSetLabel: "",
  seasonStartDate: "",
  seasonEndDate: "",
  weekStartDay: "saturday",
  businessTimezone: "America/New_York",
  participantLimit: "8",
  includeCommissionerAsMember: true,
  deckMinimumSize: "40",
  initialPackCount: "6",
  seasonPackCount: "15",
  secondarySeasonPackCount: "0",
  maxCopiesPerCard: "",
  playoffStartDate: "",
  playoffEndDate: "",
  playoffSlots: "4"
};
const PLAYOFF_DATE_ORDER_ERROR = "Playoff start date must be after regular season end date.";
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
const SEASON_PACK_OPTIONS = range(0, 15);
const PLAYOFF_SLOT_OPTIONS = ["2", "4", "6", "8"];
const WEEK_DAY_OPTIONS: WeekDay[] = [
  "saturday",
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday"
];

export function CreateSeasonForm() {
  const session = useAuthSession();
  const navigate = useNavigate();
  const [form, setForm] = useState<CreateSeasonFormState>(DEFAULT_FORM);
  const activeDraftIdRef = useRef<string | null>(null);
  const [drafts, setDrafts] = useState<SeasonDetail[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [activeDraftName, setActiveDraftName] = useState<string | null>(null);
  const [createDefaults, setCreateDefaults] = useState<CreateSeasonDefaults | null>(null);
  const [hasEditedPlayoffStartDate, setHasEditedPlayoffStartDate] = useState(false);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [pendingDeleteDraft, setPendingDeleteDraft] = useState<SeasonDetail | null>(null);
  const [isClearDraftConfirmationOpen, setIsClearDraftConfirmationOpen] = useState(false);
  const [primarySetSearchQuery, setPrimarySetSearchQuery] = useState("");
  const [primarySetSearchResults, setPrimarySetSearchResults] = useState<SetSearchResponse | null>(null);
  const [secondarySetSearchQuery, setSecondarySetSearchQuery] = useState("");
  const [secondarySetSearchResults, setSecondarySetSearchResults] = useState<SetSearchResponse | null>(null);
  const [openSetPicker, setOpenSetPicker] = useState<"primary" | "secondary" | null>(null);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isDeletingDraft, setIsDeletingDraft] = useState(false);
  const [isSearchingPrimarySets, setIsSearchingPrimarySets] = useState(false);
  const [isSearchingSecondarySets, setIsSearchingSecondarySets] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const canPublishSeason =
    session.status === "authenticated" &&
    hasPermission(session.user.permissions, "season_lifecycle.write");
  const publishValidationError = validatePublishForm(form);
  const isFormReadyToPublish = publishValidationError === null;
  const publishReadinessError =
    publishValidationError === PLAYOFF_DATE_ORDER_ERROR ? publishValidationError : null;
  const isBusy = isSaving || isPublishing || isDeletingDraft;

  useEffect(() => {
    let isMounted = true;
    void loadCreateSeasonDefaults()
      .then((defaults) => {
        if (!isMounted) {
          return;
        }
        setCreateDefaults(defaults);
        setForm((current) => {
          if (activeDraftIdRef.current !== null || current.seasonStartDate) {
            return current;
          }
          return formWithCreateDefaults(defaults, current);
        });
      })
      .catch((caught) => {
        void caught;
      });

    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    let isMounted = true;
    void listCommissionerDraftSeasons()
      .then((response) => {
        if (isMounted) {
          setDrafts(response.items);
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
    setActiveDraftId(null);
    setActiveDraftName(null);
    setSelectedDraftId("");
    setHasEditedPlayoffStartDate(false);
    setForm(formWithCreateDefaults(createDefaults));
    setPrimarySetSearchQuery("");
    setPrimarySetSearchResults(null);
    setSecondarySetSearchQuery("");
    setSecondarySetSearchResults(null);
    setOpenSetPicker(null);
  }

  async function persistDraft() {
    const payload = toPayload(form);
    return activeDraftId === null
      ? await createSeason(payload)
      : await updateSeasonDraft(activeDraftId, payload);
  }

  function handleReloadDraft(draft: SeasonDetail) {
    activeDraftIdRef.current = draft.id;
    setActiveDraftId(draft.id);
    setActiveDraftName(draft.name);
    setSelectedDraftId("");
    setHasEditedPlayoffStartDate(false);
    setForm(formFromSeason(draft));
    setPrimarySetSearchQuery(setLabel(draft));
    setPrimarySetSearchResults(null);
    setSecondarySetSearchQuery(secondarySetLabel(draft));
    setSecondarySetSearchResults(null);
    setOpenSetPicker(null);
    setError(null);
    setSuccess(null);
  }

  function handleLoadSelectedDraft() {
    const draft = drafts.find((candidate) => candidate.id === selectedDraftId);
    if (draft) {
      handleReloadDraft(draft);
    }
  }

  function openDeleteSelectedDraft() {
    const draft = drafts.find((candidate) => candidate.id === selectedDraftId);
    if (draft) {
      setPendingDeleteDraft(draft);
      setError(null);
      setSuccess(null);
    }
  }

  async function confirmDeleteDraft() {
    if (!pendingDeleteDraft) {
      return;
    }

    const draftToDelete = pendingDeleteDraft;
    setIsDeletingDraft(true);
    setError(null);
    setSuccess(null);
    try {
      await deleteSeasonDraft(draftToDelete.id);
      const nextDrafts = drafts.filter((draft) => draft.id !== draftToDelete.id);
      setDrafts(nextDrafts);
      setSelectedDraftId("");
      if (activeDraftId === draftToDelete.id) {
        resetFormState();
      }
      setPendingDeleteDraft(null);
      setSuccess("Draft deleted.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not delete this draft."));
    } finally {
      setIsDeletingDraft(false);
    }
  }

  function handleSelectSet(kind: "primary" | "secondary", set: SetSearchItem) {
    const label = `${set.name} (${set.code.toUpperCase()})`;
    if (kind === "primary") {
      setForm((current) => ({
        ...current,
        selectedSetId: set.id,
        selectedSetLabel: label
      }));
      setPrimarySetSearchQuery(label);
      setPrimarySetSearchResults(null);
      setOpenSetPicker(null);
      return;
    }
    setForm((current) => ({
      ...current,
      secondarySelectedSetId: set.id,
      secondarySelectedSetLabel: label
    }));
    setSecondarySetSearchQuery(label);
    setSecondarySetSearchResults(null);
    setOpenSetPicker(null);
  }

  function clearSecondarySet() {
    setForm((current) => ({
      ...current,
      secondarySelectedSetId: "",
      secondarySelectedSetLabel: "",
      secondarySeasonPackCount: "0"
    }));
    setSecondarySetSearchQuery("");
    setSecondarySetSearchResults(null);
    setOpenSetPicker(null);
  }

  async function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationError = validateDraftForm(form);
    if (validationError) {
      setError(validationError);
      setSuccess(null);
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSaving(true);
    try {
      const savedSeason = await persistDraft();
      setDrafts((current) => upsertDraft(current, savedSeason));
      resetFormState();
      setSuccess("Draft saved.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not save this draft."));
    } finally {
      setIsSaving(false);
    }
  }

  async function handleSaveAndPublish() {
    if (!canPublishSeason) {
      setError("You do not have permission to publish seasons.");
      setSuccess(null);
      return;
    }
    const validationError = validatePublishForm(form);
    if (validationError) {
      setError(validationError);
      setSuccess(null);
      return;
    }

    setError(null);
    setSuccess(null);
    setIsPublishing(true);
    try {
      const savedSeason = await persistDraft();
      setDrafts((current) => upsertDraft(current, savedSeason));
      setActiveDraftId(savedSeason.id);
      setActiveDraftName(savedSeason.name);
      await publishSeason(savedSeason.id);
      setDrafts((current) => current.filter((draft) => draft.id !== savedSeason.id));
      resetFormState();
      navigate("/commissioner/upcoming-seasons");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not publish this season."));
    } finally {
      setIsPublishing(false);
    }
  }

  function confirmClearDraftForm() {
    resetFormState();
    setIsClearDraftConfirmationOpen(false);
    setError(null);
    setSuccess(null);
  }

  return (
    <div className="psl-create-season-workspace">
      {success ? (
        <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
          {success}
        </ToastNotification>
      ) : null}
      <form className="psl-commissioner-panel psl-create-season-form" onSubmit={handleSaveDraft}>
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
        {error ? <div className="notification is-danger is-light">{error}</div> : null}
        {!error && publishReadinessError ? (
          <div className="notification is-danger is-light">{publishReadinessError}</div>
        ) : null}
        {activeDraftName ? (
          <p className="psl-create-season-editing-indicator">Editing draft: {activeDraftName}</p>
        ) : null}

        <fieldset>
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

        <fieldset>
          <legend>Sets</legend>
          <div className="psl-create-season-row-grid psl-create-season-set-grid">
            <SetPicker
              className="psl-create-season-span-6"
              isSearching={isSearchingPrimarySets}
              label="Primary deck set"
              required
              isOpen={openSetPicker === "primary"}
              onQueryChange={setPrimarySetSearchQuery}
              onSelect={(set) => handleSelectSet("primary", set)}
              onToggle={() => setOpenSetPicker((current) => (current === "primary" ? null : "primary"))}
              query={primarySetSearchQuery}
              results={primarySetSearchResults}
              selectedLabel={form.selectedSetLabel}
            />
            <SetPicker
              className="psl-create-season-span-6"
              isSearching={isSearchingSecondarySets}
              label="Secondary deck set"
              onClear={clearSecondarySet}
              isOpen={openSetPicker === "secondary"}
              onQueryChange={setSecondarySetSearchQuery}
              onSelect={(set) => handleSelectSet("secondary", set)}
              onToggle={() => setOpenSetPicker((current) => (current === "secondary" ? null : "secondary"))}
              query={secondarySetSearchQuery}
              results={secondarySetSearchResults}
              selectedLabel={form.secondarySelectedSetLabel}
            />
          </div>
        </fieldset>

        <fieldset>
          <legend>Calendar</legend>
          <div className="psl-create-season-row-grid psl-create-season-three-column-grid">
            <DateField
              className="psl-create-season-span-4"
              label="Season start date"
              onChange={(value) => updateField("seasonStartDate", value)}
              required
              value={form.seasonStartDate}
            />
            <DateField
              className="psl-create-season-span-4"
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

        <fieldset>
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
              label="Season packs"
              onChange={(value) => updateField("seasonPackCount", value)}
              options={SEASON_PACK_OPTIONS}
              value={form.seasonPackCount}
            />
            <SelectField
              className="psl-create-season-span-3"
              disabled={!form.secondarySelectedSetId}
              label="Secondary season packs"
              onChange={(value) => updateField("secondarySeasonPackCount", value)}
              options={SEASON_PACK_OPTIONS}
              value={form.secondarySelectedSetId ? form.secondarySeasonPackCount : "0"}
            />
          </div>
        </fieldset>

        <fieldset>
          <legend>Playoffs</legend>
          <div className="psl-create-season-row-grid psl-create-season-three-column-grid">
            <DateField
              className="psl-create-season-span-4"
              label="Playoff start date"
              onChange={handlePlayoffStartDateChange}
              required
              value={form.playoffStartDate}
            />
            <DateField
              className="psl-create-season-span-4"
              label="Playoff end date"
              onChange={(value) => updateField("playoffEndDate", value)}
              required
              value={form.playoffEndDate}
            />
            <SelectField
              className="psl-create-season-span-4"
              label="Playoff slots"
              onChange={(value) => updateField("playoffSlots", value)}
              options={PLAYOFF_SLOT_OPTIONS}
              value={form.playoffSlots}
            />
          </div>
        </fieldset>

        <div className="buttons psl-form-actions">
          <button className="button psl-vault-action-button" disabled={isBusy} type="submit">
            <Save aria-hidden="true" size={16} />
            <span>{isSaving ? "Saving" : "Save draft"}</span>
          </button>
          <button
            className="button psl-vault-action-button"
            disabled={isBusy || !canPublishSeason || !isFormReadyToPublish}
            onClick={() => void handleSaveAndPublish()}
            type="button"
          >
            <Send aria-hidden="true" size={16} />
            <span>{isPublishing ? "Publishing" : "Save and publish"}</span>
          </button>
          <button
            className="button psl-vault-action-button"
            disabled={isBusy}
            onClick={() => {
              setError(null);
              setSuccess(null);
              setIsClearDraftConfirmationOpen(true);
            }}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={16} />
            <span>Clear draft</span>
          </button>
        </div>
      </form>
      <CreateSeasonConfirmationDialog
        closeAriaLabel="Close clear draft confirmation"
        confirmIcon={<RefreshCw aria-hidden="true" size={15} />}
        confirmLabel="Clear draft"
        headingId="clear-season-draft-form-dialog-heading"
        isOpen={isClearDraftConfirmationOpen}
        onCancel={() => setIsClearDraftConfirmationOpen(false)}
        onConfirm={confirmClearDraftForm}
        title="Clear draft form"
      >
        <p>Discard unsaved changes to this draft form?</p>
        <p>This clears the form and keeps any saved drafts unchanged.</p>
      </CreateSeasonConfirmationDialog>
      <CreateSeasonConfirmationDialog
        closeAriaLabel="Close delete draft confirmation"
        confirmLabel={isDeletingDraft ? "Deleting" : "Delete"}
        headingId="delete-season-draft-dialog-heading"
        isOpen={pendingDeleteDraft !== null}
        onCancel={() => setPendingDeleteDraft(null)}
        onConfirm={() => void confirmDeleteDraft()}
        title={pendingDeleteDraft ? `Delete ${pendingDeleteDraft.name}` : "Delete draft"}
      >
        <p>Are you sure you want to delete this season draft?</p>
        <p>This removes the saved draft and keeps published seasons unchanged.</p>
      </CreateSeasonConfirmationDialog>
    </div>
  );
}

function DateField({
  className = "",
  label,
  onChange,
  required = false,
  value
}: {
  className?: string;
  label: string;
  onChange: (value: string) => void;
  required?: boolean;
  value: string;
}) {
  return (
    <label className={`field psl-create-season-field ${className}`.trim()}>
      <RequiredLabel required={required}>{label}</RequiredLabel>
      <span className="control">
        <input
          aria-label={label}
          className="input"
          onChange={(event) => onChange(event.target.value)}
          type="date"
          value={value}
        />
      </span>
    </label>
  );
}

function SelectField({
  className = "",
  disabled = false,
  label,
  onChange,
  options,
  required = false,
  value
}: {
  className?: string;
  disabled?: boolean;
  label: string;
  onChange: (value: string) => void;
  options: Array<string | { label: string; value: string }>;
  required?: boolean;
  value: string;
}) {
  return (
    <label className={`field psl-create-season-field ${className}`.trim()}>
      <RequiredLabel required={required}>{label}</RequiredLabel>
      <span className="control">
        <span className="select is-fullwidth">
          <select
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
    </label>
  );
}

function SetPicker({
  className = "",
  isOpen,
  isSearching,
  label,
  onClear,
  onQueryChange,
  required = false,
  onSelect,
  onToggle,
  query,
  results,
  selectedLabel
}: {
  className?: string;
  isOpen: boolean;
  isSearching: boolean;
  label: string;
  onClear?: () => void;
  onQueryChange: (value: string) => void;
  required?: boolean;
  onSelect: (set: SetSearchItem) => void;
  onToggle: () => void;
  query: string;
  results: SetSearchResponse | null;
  selectedLabel: string;
}) {
  const visibleSets = results?.items ?? [];

  return (
    <div className={`field psl-create-season-field psl-filter-dropdown psl-create-season-set-picker ${className}`.trim()}>
      <RequiredLabel required={required}>{label}</RequiredLabel>
      <button
        aria-expanded={isOpen}
        aria-label={label}
        className="button psl-filter-dropdown-trigger psl-create-season-set-trigger"
        onClick={onToggle}
        type="button"
      >
        <span>{selectedLabel || "Select set"}</span>
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {isOpen ? (
        <div className="psl-filter-dropdown-menu psl-create-season-set-menu">
          <div className="control psl-set-filter-search">
            <input
              aria-label={`Filter ${label.toLowerCase()} sets`}
              className="input"
              onChange={(event) => onQueryChange(event.target.value)}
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
              ? visibleSets.map((set) => (
                  <button
                    className="button psl-create-season-set-option"
                    key={set.id}
                    onClick={() => onSelect(set)}
                    type="button"
                  >
                    <span>{set.name}</span>
                    <span>{set.code.toUpperCase()}</span>
                  </button>
                ))
              : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function CreateSeasonConfirmationDialog({
  children,
  closeAriaLabel,
  confirmIcon,
  confirmLabel,
  headingId,
  isOpen,
  onCancel,
  onConfirm,
  title
}: {
  children: ReactNode;
  closeAriaLabel: string;
  confirmIcon?: ReactNode;
  confirmLabel: string;
  headingId: string;
  isOpen: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  title: string;
}) {
  if (!isOpen) {
    return null;
  }

  return (
    <div className="psl-vault-modal-backdrop">
      <section
        aria-labelledby={headingId}
        aria-modal="true"
        className="psl-vault-modal"
        role="dialog"
      >
        <div className="psl-vault-modal-header">
          <h2 id={headingId}>{title}</h2>
          <button
            aria-label={closeAriaLabel}
            className="psl-vault-modal-close"
            onClick={onCancel}
            type="button"
          >
            X
          </button>
        </div>
        <div className="psl-vault-confirmation-copy">{children}</div>
        <div className="psl-vault-confirmation-actions">
          <button className="button psl-vault-action-button" onClick={onCancel} type="button">
            Cancel
          </button>
          <button className="button psl-vault-action-button" onClick={onConfirm} type="button">
            {confirmIcon ?? <Trash2 aria-hidden="true" size={15} />}
            <span>{confirmLabel}</span>
          </button>
        </div>
      </section>
    </div>
  );
}

function formWithCreateDefaults(
  defaults: CreateSeasonDefaults | null,
  base: CreateSeasonFormState = DEFAULT_FORM
): CreateSeasonFormState {
  if (defaults === null) {
    return { ...base };
  }
  return {
    ...base,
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
  return {
    name: season.name,
    selectedSetId: season.selectedSetId ?? "",
    selectedSetLabel: setLabel(season),
    secondarySelectedSetId: season.secondarySelectedSetId ?? "",
    secondarySelectedSetLabel: secondarySetLabel(season),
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
    playoffSlots: String(season.playoffSlots)
  };
}

function toPayload(form: CreateSeasonFormState): SeasonCreatePayload {
  return {
    name: form.name,
    selectedSetId: form.selectedSetId || null,
    secondarySelectedSetId: form.secondarySelectedSetId || null,
    seasonStartDate: form.seasonStartDate || null,
    weekStartDay: form.weekStartDay,
    businessTimezone: form.businessTimezone,
    seasonEndDate: form.seasonEndDate || null,
    playoffStartDate: form.playoffStartDate || null,
    playoffEndDate: form.playoffEndDate || null,
    playoffSlots: numberField(form.playoffSlots, 4),
    participantLimit: numberField(form.participantLimit, 8),
    includeCommissionerAsMember: form.includeCommissionerAsMember,
    deckMinimumSize: numberField(form.deckMinimumSize, 40),
    initialPackCount: numberField(form.initialPackCount, 6, 0),
    seasonPackCount: numberField(form.seasonPackCount, 15, 0),
    secondarySeasonPackCount: form.secondarySelectedSetId
      ? numberField(form.secondarySeasonPackCount, 0, 0)
      : 0,
    maxCopiesPerCard: form.maxCopiesPerCard.trim() ? numberField(form.maxCopiesPerCard, 1) : null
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

function validateDraftForm(form: CreateSeasonFormState): string | null {
  if (!form.name.trim()) {
    return "Season name is required.";
  }
  const initialPackCount = numberField(form.initialPackCount, 6, 0);
  const seasonPackCount = numberField(form.seasonPackCount, 15, 0);
  if (initialPackCount > seasonPackCount) {
    return "Initial pack count cannot exceed season packs.";
  }
  if (!form.secondarySelectedSetId && numberField(form.secondarySeasonPackCount, 0, 0) !== 0) {
    return "Secondary season packs require a secondary deck set.";
  }
  return null;
}

function validatePublishForm(form: CreateSeasonFormState): string | null {
  const draftValidationError = validateDraftForm(form);
  if (draftValidationError) {
    return draftValidationError;
  }
  if (!form.selectedSetId) {
    return "Primary deck set is required before publishing.";
  }
  if (!form.seasonStartDate) {
    return "Season start date is required before publishing.";
  }
  if (!form.seasonEndDate) {
    return "Regular season end date is required before publishing.";
  }
  if (!form.playoffStartDate) {
    return "Playoff start date is required before publishing.";
  }
  if (!form.playoffEndDate) {
    return "Playoff end date is required before publishing.";
  }
  if (form.playoffStartDate <= form.seasonEndDate) {
    return PLAYOFF_DATE_ORDER_ERROR;
  }
  return null;
}

function numberField(value: string, fallback: number, min = 1): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

function setLabel(season: SeasonDetail): string {
  return season.selectedSet
    ? `${season.selectedSet.name} (${season.selectedSet.code.toUpperCase()})`
    : "";
}

function secondarySetLabel(season: SeasonDetail): string {
  return season.secondarySelectedSet
    ? `${season.secondarySelectedSet.name} (${season.secondarySelectedSet.code.toUpperCase()})`
    : "";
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
