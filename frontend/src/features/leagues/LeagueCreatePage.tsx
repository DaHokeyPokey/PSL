import { Search } from "lucide-react";
import { FormEvent, useState } from "react";

import { ApiClientError } from "../../api/client";
import { SetSearchItem, searchSets } from "../../api/cards";
import { LeagueCreatePayload, WeekDay, createLeague } from "../../api/leagues";

export interface LeagueCreateForm {
  name: string;
  description: string;
  seasonStartDate: string;
  weekStartDay: WeekDay;
  seasonEndDate: string;
  playoffStartDate: string;
  playoffEndDate: string;
  playoffSlots: string;
  leagueSizeLimit: string;
  deckMinimumSize: string;
  maxCopiesPerCard: string;
  visibility: "private" | "public";
}

const initialForm: LeagueCreateForm = {
  name: "",
  description: "",
  seasonStartDate: "",
  weekStartDay: "saturday",
  seasonEndDate: "",
  playoffStartDate: "",
  playoffEndDate: "",
  playoffSlots: "4",
  leagueSizeLimit: "8",
  deckMinimumSize: "40",
  maxCopiesPerCard: "",
  visibility: "private"
};

export function LeagueCreatePage() {
  const [form, setForm] = useState<LeagueCreateForm>(initialForm);
  const [setQuery, setSetQuery] = useState("");
  const [setResults, setSetResults] = useState<SetSearchItem[]>([]);
  const [selectedSet, setSelectedSet] = useState<SetSearchItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isSearchingSets, setIsSearchingSets] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSetSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = setQuery.trim();
    if (!query) {
      setError("Enter a set name or code.");
      return;
    }

    setError(null);
    setIsSearchingSets(true);
    try {
      const results = await searchSets({ limit: 10, query });
      setSetResults(results.items);
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not search sets right now."));
    } finally {
      setIsSearchingSets(false);
    }
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSet) {
      setError("Select a stored set before creating the league.");
      return;
    }

    setError(null);
    setSuccess(null);
    setIsSubmitting(true);
    try {
      await createLeague(toCreatePayload(form, selectedSet.id));
      setSuccess("League created.");
    } catch (caught) {
      setError(safeLeagueError(caught, "We could not create this league."));
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <section className="section psl-page-section">
      <div className="content">
        <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Leagues</p>
        <h1>Create league</h1>
      </div>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      {success ? (
        <div className="notification is-success is-light" role="status">
          {success}
        </div>
      ) : null}

      <form className="box psl-tool-panel" onSubmit={handleSetSearch}>
        <div className="field">
          <label className="label" htmlFor="league-set-search">
            Find selected set
          </label>
          <div className="control has-icons-left">
            <input
              className="input"
              id="league-set-search"
              maxLength={120}
              onChange={(event) => setSetQuery(event.target.value)}
              placeholder="Foundations"
              type="search"
              value={setQuery}
            />
            <span className="icon is-left">
              <Search aria-hidden="true" size={18} />
            </span>
          </div>
        </div>
        <button className="button is-light" disabled={isSearchingSets} type="submit">
          <Search aria-hidden="true" size={18} />
          <span>{isSearchingSets ? "Searching sets" : "Search sets"}</span>
        </button>
      </form>

      {setResults.length > 0 ? (
        <div className="psl-result-list">
          {setResults.map((set) => (
            <article className="box psl-result-item" key={set.id}>
              <div>
                <h2 className="title is-5">{set.name}</h2>
                <p className="subtitle is-6">
                  {set.code.toUpperCase()} {set.setType}
                </p>
              </div>
              <button
                className="button is-small is-primary"
                onClick={() => setSelectedSet(set)}
                type="button"
              >
                Select {set.name}
              </button>
            </article>
          ))}
        </div>
      ) : null}

      {selectedSet ? (
        <div className="notification is-info is-light">
          Selected set: {selectedSet.name} ({selectedSet.code.toUpperCase()})
        </div>
      ) : null}

      <form className="box psl-tool-panel" onSubmit={handleCreate}>
        <LeagueSettingsFields form={form} onChange={setForm} showLeagueName />
        <button className="button is-primary" disabled={isSubmitting} type="submit">
          {isSubmitting ? "Creating league" : "Create league"}
        </button>
      </form>
    </section>
  );
}

export function LeagueSettingsFields({
  form,
  onChange,
  showLeagueName = false
}: {
  form: LeagueCreateForm;
  onChange: (form: LeagueCreateForm) => void;
  showLeagueName?: boolean;
}) {
  function update<Field extends keyof LeagueCreateForm>(
    field: Field,
    value: LeagueCreateForm[Field]
  ) {
    onChange({ ...form, [field]: value });
  }

  return (
    <>
      {showLeagueName ? (
        <>
          <div className="field">
            <label className="label" htmlFor="league-name">
              League name
            </label>
            <input
              className="input"
              id="league-name"
              maxLength={160}
              onChange={(event) => update("name", event.target.value)}
              value={form.name}
            />
          </div>
          <div className="field">
            <label className="label" htmlFor="league-description">
              Description
            </label>
            <textarea
              className="textarea"
              id="league-description"
              maxLength={5000}
              onChange={(event) => update("description", event.target.value)}
              value={form.description}
            />
          </div>
        </>
      ) : null}
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="season-start-date">
            Season start date
          </label>
          <input
            className="input"
            id="season-start-date"
            onChange={(event) => update("seasonStartDate", event.target.value)}
            type="date"
            value={form.seasonStartDate}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="season-end-date">
            Season end date
          </label>
          <input
            className="input"
            id="season-end-date"
            onChange={(event) => update("seasonEndDate", event.target.value)}
            type="date"
            value={form.seasonEndDate}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="week-start-day">
            Week start day
          </label>
          <div className="select is-fullwidth">
            <select
              id="week-start-day"
              onChange={(event) => update("weekStartDay", event.target.value as WeekDay)}
              value={form.weekStartDay}
            >
              <option value="saturday">Saturday</option>
              <option value="sunday">Sunday</option>
              <option value="monday">Monday</option>
              <option value="tuesday">Tuesday</option>
              <option value="wednesday">Wednesday</option>
              <option value="thursday">Thursday</option>
              <option value="friday">Friday</option>
            </select>
          </div>
        </div>
      </div>
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="playoff-start-date">
            Playoff start date
          </label>
          <input
            className="input"
            id="playoff-start-date"
            onChange={(event) => update("playoffStartDate", event.target.value)}
            type="date"
            value={form.playoffStartDate}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="playoff-end-date">
            Playoff end date
          </label>
          <input
            className="input"
            id="playoff-end-date"
            onChange={(event) => update("playoffEndDate", event.target.value)}
            type="date"
            value={form.playoffEndDate}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="playoff-slots">
            Playoff slots
          </label>
          <input
            className="input"
            id="playoff-slots"
            min={2}
            onChange={(event) => update("playoffSlots", event.target.value)}
            type="number"
            value={form.playoffSlots}
          />
        </div>
      </div>
      <div className="columns">
        <div className="column">
          <label className="label" htmlFor="league-size-limit">
            League size limit
          </label>
          <input
            className="input"
            id="league-size-limit"
            min={1}
            onChange={(event) => update("leagueSizeLimit", event.target.value)}
            type="number"
            value={form.leagueSizeLimit}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="deck-minimum-size">
            Deck minimum size
          </label>
          <input
            className="input"
            id="deck-minimum-size"
            min={1}
            onChange={(event) => update("deckMinimumSize", event.target.value)}
            type="number"
            value={form.deckMinimumSize}
          />
        </div>
        <div className="column">
          <label className="label" htmlFor="max-copies-per-card">
            Max copies per card
          </label>
          <input
            className="input"
            id="max-copies-per-card"
            min={1}
            onChange={(event) => update("maxCopiesPerCard", event.target.value)}
            placeholder="No limit"
            type="number"
            value={form.maxCopiesPerCard}
          />
        </div>
      </div>
      <div className="field">
        <label className="label" htmlFor="league-visibility">
          Visibility
        </label>
        <div className="select">
          <select
            id="league-visibility"
            onChange={(event) => update("visibility", event.target.value as "private" | "public")}
            value={form.visibility}
          >
            <option value="private">Private</option>
            <option value="public">Public</option>
          </select>
        </div>
      </div>
    </>
  );
}

export function toCreatePayload(form: LeagueCreateForm, selectedSetId: string): LeagueCreatePayload {
  return {
    ...toSettingsPayload(form, selectedSetId),
    name: form.name,
    description: form.description
  };
}

export function toSettingsPayload(form: LeagueCreateForm, selectedSetId: string) {
  return {
    selectedSetId,
    seasonStartDate: form.seasonStartDate,
    weekStartDay: form.weekStartDay,
    seasonEndDate: form.seasonEndDate,
    playoffStartDate: form.playoffStartDate || null,
    playoffEndDate: form.playoffEndDate || null,
    playoffSlots: numberField(form.playoffSlots, 4),
    leagueSizeLimit: numberField(form.leagueSizeLimit, 8),
    deckMinimumSize: numberField(form.deckMinimumSize, 40),
    maxCopiesPerCard: form.maxCopiesPerCard.trim()
      ? numberField(form.maxCopiesPerCard, 1)
      : null,
    visibility: form.visibility
  };
}

export function leagueFormFromDetail(league: {
  name: string;
  description: string | null;
  seasonStartDate: string;
  weekStartDay: WeekDay;
  seasonEndDate: string;
  playoffStartDate: string | null;
  playoffEndDate: string | null;
  playoffSlots: number;
  leagueSizeLimit: number;
  deckMinimumSize: number;
  maxCopiesPerCard: number | null;
  visibility: "private" | "public";
}): LeagueCreateForm {
  return {
    name: league.name,
    description: league.description ?? "",
    seasonStartDate: league.seasonStartDate,
    weekStartDay: league.weekStartDay,
    seasonEndDate: league.seasonEndDate,
    playoffStartDate: league.playoffStartDate ?? "",
    playoffEndDate: league.playoffEndDate ?? "",
    playoffSlots: String(league.playoffSlots),
    leagueSizeLimit: String(league.leagueSizeLimit),
    deckMinimumSize: String(league.deckMinimumSize),
    maxCopiesPerCard: league.maxCopiesPerCard === null ? "" : String(league.maxCopiesPerCard),
    visibility: league.visibility
  };
}

export function safeLeagueError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}

function numberField(value: string, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}
