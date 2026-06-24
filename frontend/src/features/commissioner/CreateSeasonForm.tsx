import { FilePlus2, RefreshCw, Save, Search } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";

import { searchSets, SetSearchItem, SetSearchResponse } from "../../api/cards";
import {
  SeasonCreatePayload,
  SeasonDetail,
  SeasonJoinPolicy,
  SeasonVisibility,
  WeekDay,
  createSeason,
  listCommissionerDraftSeasons,
  updateSeasonDraft
} from "../../api/seasons";
import { safeSeasonError } from "../seasons/seasonErrors";

interface CreateSeasonFormState {
  name: string;
  description: string;
  selectedSetId: string;
  selectedSetLabel: string;
  visibility: SeasonVisibility;
  seasonStartDate: string;
  seasonEndDate: string;
  weekStartDay: WeekDay;
  businessTimezone: string;
  joinPolicy: SeasonJoinPolicy;
  participantLimit: string;
  deckMinimumSize: string;
  initialPackCount: string;
  seasonPackCount: string;
  maxCopiesPerCard: string;
  playoffStartDate: string;
  playoffEndDate: string;
  playoffSlots: string;
}

const DEFAULT_FORM: CreateSeasonFormState = {
  name: "",
  description: "",
  selectedSetId: "",
  selectedSetLabel: "",
  visibility: "private",
  seasonStartDate: "",
  seasonEndDate: "",
  weekStartDay: "saturday",
  businessTimezone: "America/New_York",
  joinPolicy: "request_to_join",
  participantLimit: "8",
  deckMinimumSize: "40",
  initialPackCount: "6",
  seasonPackCount: "15",
  maxCopiesPerCard: "",
  playoffStartDate: "",
  playoffEndDate: "",
  playoffSlots: "4"
};

export function CreateSeasonForm() {
  const [form, setForm] = useState<CreateSeasonFormState>(DEFAULT_FORM);
  const [drafts, setDrafts] = useState<SeasonDetail[]>([]);
  const [activeDraftId, setActiveDraftId] = useState<string | null>(null);
  const [setSearchQuery, setSetSearchQuery] = useState("");
  const [setSearchResults, setSetSearchResults] = useState<SetSearchResponse | null>(null);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSearchingSets, setIsSearchingSets] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    void listCommissionerDraftSeasons()
      .then((response) => {
        if (isMounted) {
          setDrafts(response.items);
          setError(null);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load saved drafts."));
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

  function updateField<K extends keyof CreateSeasonFormState>(
    field: K,
    value: CreateSeasonFormState[K]
  ) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function handleNewDraft() {
    setActiveDraftId(null);
    setForm(DEFAULT_FORM);
    setSetSearchQuery("");
    setSetSearchResults(null);
    setError(null);
    setSuccess(null);
  }

  function handleReloadDraft(draft: SeasonDetail) {
    setActiveDraftId(draft.id);
    setForm(formFromSeason(draft));
    setSetSearchQuery(setLabel(draft));
    setSetSearchResults(null);
    setError(null);
    setSuccess(null);
  }

  async function handleSetSearch() {
    setError(null);
    setSuccess(null);
    setIsSearchingSets(true);
    try {
      setSetSearchResults(await searchSets({ query: setSearchQuery }));
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not search Magic sets."));
    } finally {
      setIsSearchingSets(false);
    }
  }

  function handleSelectSet(set: SetSearchItem) {
    const label = `${set.name} (${set.code.toUpperCase()})`;
    setForm((current) => ({
      ...current,
      selectedSetId: set.id,
      selectedSetLabel: label
    }));
    setSetSearchQuery(label);
    setSetSearchResults(null);
  }

  async function handleSaveDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validationError = validateForm(form);
    if (validationError) {
      setError(validationError);
      setSuccess(null);
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSaving(true);
    try {
      const payload = toPayload(form);
      const savedSeason =
        activeDraftId === null
          ? await createSeason(payload)
          : await updateSeasonDraft(activeDraftId, payload);
      setActiveDraftId(savedSeason.id);
      setForm(formFromSeason(savedSeason));
      setSetSearchQuery(setLabel(savedSeason));
      setDrafts((current) => upsertDraft(current, savedSeason));
      setSuccess("Draft saved.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not save this draft."));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="psl-create-season-workspace">
      <section className="psl-commissioner-panel psl-season-drafts-panel">
        <div className="psl-create-season-heading">
          <div>
            <p className="heading">Season setup</p>
            <h2 className="title is-4">Create a Season</h2>
          </div>
          <button className="button is-small is-light" onClick={handleNewDraft} type="button">
            <FilePlus2 aria-hidden="true" size={16} />
            <span>New draft</span>
          </button>
        </div>
        <h3 className="title is-6">Drafts</h3>
        {isLoadingDrafts ? <p className="has-text-grey">Loading drafts...</p> : null}
        {!isLoadingDrafts && drafts.length === 0 ? (
          <p className="has-text-grey">No saved drafts.</p>
        ) : null}
        <div className="psl-season-draft-list">
          {drafts.map((draft) => (
            <button
              className={`button is-small${draft.id === activeDraftId ? " is-info" : " is-light"}`}
              key={draft.id}
              onClick={() => handleReloadDraft(draft)}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={15} />
              <span>Reload {draft.name}</span>
            </button>
          ))}
        </div>
      </section>

      <form className="psl-commissioner-panel psl-create-season-form" onSubmit={handleSaveDraft}>
        {error ? <div className="notification is-danger is-light">{error}</div> : null}
        {success ? <div className="notification is-success is-light">{success}</div> : null}

        <fieldset>
          <legend>Season</legend>
          <div className="psl-create-season-grid">
            <label className="field">
              <span className="label">Season name</span>
              <span className="control">
                <input
                  className="input"
                  onChange={(event) => updateField("name", event.target.value)}
                  required
                  type="text"
                  value={form.name}
                />
              </span>
            </label>
            <label className="field">
              <span className="label">Visibility</span>
              <span className="control">
                <span className="select is-fullwidth">
                  <select
                    onChange={(event) =>
                      updateField("visibility", event.target.value as SeasonVisibility)
                    }
                    value={form.visibility}
                  >
                    <option value="private">Private</option>
                    <option value="unlisted">Unlisted</option>
                    <option value="public">Public</option>
                  </select>
                </span>
              </span>
            </label>
            <label className="field psl-create-season-wide">
              <span className="label">Description</span>
              <span className="control">
                <textarea
                  className="textarea"
                  onChange={(event) => updateField("description", event.target.value)}
                  rows={3}
                  value={form.description}
                />
              </span>
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Set</legend>
          <div className="psl-set-search-row">
            <label className="field">
              <span className="label">Selected set</span>
              <span className="control">
                <input
                  className="input"
                  onChange={(event) => setSetSearchQuery(event.target.value)}
                  placeholder="Search sets"
                  type="search"
                  value={setSearchQuery}
                />
              </span>
            </label>
            <button
              className="button is-light"
              disabled={isSearchingSets}
              onClick={() => void handleSetSearch()}
              type="button"
            >
              <Search aria-hidden="true" size={16} />
              <span>{isSearchingSets ? "Searching" : "Search sets"}</span>
            </button>
          </div>
          {form.selectedSetLabel ? (
            <p className="psl-selected-set-label">{form.selectedSetLabel}</p>
          ) : null}
          {setSearchResults ? (
            <div className="psl-season-set-results">
              {setSearchResults.items.map((set) => (
                <button
                  className="button is-small is-light"
                  key={set.id}
                  onClick={() => handleSelectSet(set)}
                  type="button"
                >
                  <span>{set.name}</span>
                  <span>{set.code.toUpperCase()}</span>
                </button>
              ))}
            </div>
          ) : null}
        </fieldset>

        <fieldset>
          <legend>Calendar</legend>
          <div className="psl-create-season-grid">
            <DateField
              label="Season start date"
              onChange={(value) => updateField("seasonStartDate", value)}
              value={form.seasonStartDate}
            />
            <DateField
              label="Regular season end date"
              onChange={(value) => updateField("seasonEndDate", value)}
              value={form.seasonEndDate}
            />
            <label className="field">
              <span className="label">Week starts on</span>
              <span className="control">
                <span className="select is-fullwidth">
                  <select
                    onChange={(event) => updateField("weekStartDay", event.target.value as WeekDay)}
                    value={form.weekStartDay}
                  >
                    {["saturday", "sunday", "monday", "tuesday", "wednesday", "thursday", "friday"].map(
                      (day) => (
                        <option key={day} value={day}>
                          {titleCase(day)}
                        </option>
                      )
                    )}
                  </select>
                </span>
              </span>
            </label>
            <label className="field">
              <span className="label">Business timezone</span>
              <span className="control">
                <input className="input" readOnly type="text" value={form.businessTimezone} />
              </span>
            </label>
          </div>
        </fieldset>

        <fieldset>
          <legend>Participation</legend>
          <div className="psl-create-season-grid">
            <label className="field">
              <span className="label">Join policy</span>
              <span className="control">
                <span className="select is-fullwidth">
                  <select
                    onChange={(event) =>
                      updateField("joinPolicy", event.target.value as SeasonJoinPolicy)
                    }
                    value={form.joinPolicy}
                  >
                    <option value="request_to_join">Request to join</option>
                    <option value="invite_only">Invite only</option>
                    <option value="open">Open</option>
                  </select>
                </span>
              </span>
            </label>
            <NumberField
              label="Participant limit"
              min={1}
              onChange={(value) => updateField("participantLimit", value)}
              value={form.participantLimit}
            />
          </div>
        </fieldset>

        <fieldset>
          <legend>Decks and Packs</legend>
          <div className="psl-create-season-grid">
            <NumberField
              label="Deck minimum size"
              min={1}
              onChange={(value) => updateField("deckMinimumSize", value)}
              value={form.deckMinimumSize}
            />
            <NumberField
              label="Max copies per card"
              min={1}
              onChange={(value) => updateField("maxCopiesPerCard", value)}
              value={form.maxCopiesPerCard}
            />
            <NumberField
              label="Initial pack count"
              min={0}
              onChange={(value) => updateField("initialPackCount", value)}
              value={form.initialPackCount}
            />
            <NumberField
              label="Season packs"
              min={0}
              onChange={(value) => updateField("seasonPackCount", value)}
              value={form.seasonPackCount}
            />
          </div>
        </fieldset>

        <fieldset>
          <legend>Playoffs</legend>
          <div className="psl-create-season-grid">
            <DateField
              label="Playoff start date"
              onChange={(value) => updateField("playoffStartDate", value)}
              value={form.playoffStartDate}
            />
            <DateField
              label="Playoff end date"
              onChange={(value) => updateField("playoffEndDate", value)}
              value={form.playoffEndDate}
            />
            <label className="field">
              <span className="label">Playoff slots</span>
              <span className="control">
                <span className="select is-fullwidth">
                  <select
                    onChange={(event) => updateField("playoffSlots", event.target.value)}
                    value={form.playoffSlots}
                  >
                    <option value="2">2</option>
                    <option value="4">4</option>
                    <option value="6">6</option>
                    <option value="8">8</option>
                  </select>
                </span>
              </span>
            </label>
          </div>
        </fieldset>

        <div className="buttons psl-form-actions">
          <button className="button is-primary" disabled={isSaving} type="submit">
            <Save aria-hidden="true" size={16} />
            <span>{isSaving ? "Saving" : "Save draft"}</span>
          </button>
        </div>
      </form>
    </div>
  );
}

function DateField({
  label,
  onChange,
  value
}: {
  label: string;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <span className="control">
        <input className="input" onChange={(event) => onChange(event.target.value)} type="date" value={value} />
      </span>
    </label>
  );
}

function NumberField({
  label,
  min,
  onChange,
  value
}: {
  label: string;
  min: number;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <span className="control">
        <input
          className="input"
          min={min}
          onChange={(event) => onChange(event.target.value)}
          type="number"
          value={value}
        />
      </span>
    </label>
  );
}

function formFromSeason(season: SeasonDetail): CreateSeasonFormState {
  return {
    name: season.name,
    description: season.description ?? "",
    selectedSetId: season.selectedSetId ?? "",
    selectedSetLabel: setLabel(season),
    visibility: season.visibility,
    seasonStartDate: season.seasonStartDate ?? "",
    seasonEndDate: season.seasonEndDate ?? "",
    weekStartDay: season.weekStartDay,
    businessTimezone: season.businessTimezone,
    joinPolicy: season.joinPolicy,
    participantLimit: String(season.participantLimit),
    deckMinimumSize: String(season.deckMinimumSize),
    initialPackCount: String(season.initialPackCount),
    seasonPackCount: String(season.seasonPackCount),
    maxCopiesPerCard: season.maxCopiesPerCard === null ? "" : String(season.maxCopiesPerCard),
    playoffStartDate: season.playoffStartDate ?? "",
    playoffEndDate: season.playoffEndDate ?? "",
    playoffSlots: String(season.playoffSlots)
  };
}

function toPayload(form: CreateSeasonFormState): SeasonCreatePayload {
  return {
    name: form.name,
    description: form.description || null,
    selectedSetId: form.selectedSetId || null,
    seasonStartDate: form.seasonStartDate || null,
    weekStartDay: form.weekStartDay,
    businessTimezone: form.businessTimezone,
    joinPolicy: form.joinPolicy,
    seasonEndDate: form.seasonEndDate || null,
    playoffStartDate: form.playoffStartDate || null,
    playoffEndDate: form.playoffEndDate || null,
    playoffSlots: numberField(form.playoffSlots, 4),
    participantLimit: numberField(form.participantLimit, 8),
    deckMinimumSize: numberField(form.deckMinimumSize, 40),
    initialPackCount: numberField(form.initialPackCount, 6, 0),
    seasonPackCount: numberField(form.seasonPackCount, 15, 0),
    maxCopiesPerCard: form.maxCopiesPerCard.trim() ? numberField(form.maxCopiesPerCard, 1) : null,
    visibility: form.visibility
  };
}

function validateForm(form: CreateSeasonFormState): string | null {
  if (!form.name.trim()) {
    return "Season name is required.";
  }
  const initialPackCount = numberField(form.initialPackCount, 6, 0);
  const seasonPackCount = numberField(form.seasonPackCount, 15, 0);
  if (initialPackCount > seasonPackCount) {
    return "Initial pack count cannot exceed season packs.";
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

function upsertDraft(drafts: SeasonDetail[], savedSeason: SeasonDetail): SeasonDetail[] {
  return [savedSeason, ...drafts.filter((draft) => draft.id !== savedSeason.id)];
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
