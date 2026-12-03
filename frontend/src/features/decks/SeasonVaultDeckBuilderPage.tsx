import { type MouseEvent, useContext, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { loadSeason } from "../../api/seasons";
import {
  loadWeeklySubmission,
  upsertWeeklySubmission,
  type SeasonDeckChange,
  type WeeklyAddOpenWeek,
  type WeeklySubmission
} from "../../api/vault";
import { NavbarTitleContext } from "../../app/AppShell";
import { formatDate, formatMatchTime } from "../../app/formatTime";
import { todayDateString } from "../../app/sandboxClock";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ToastNotification } from "../../components/ToastNotification";
import { safeSeasonError } from "../seasons/seasonErrors";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { ImportWizardDialog } from "../vault/ImportWizardDialog";
import { VaultDeckBuilderPage } from "../vault/VaultDeckBuilderPage";
import type { VaultSetSearchItem } from "../vault/vaultDeckBuilderTypes";
import { addImportedRows, WeeklyAddVault, weeklyAddPickKey, type WeeklyAddDraft } from "./WeeklyAddVault";

export function SeasonVaultDeckBuilderPage() {
  const location = useLocation();
  const { seasonId } = useParams();
  const routeSeasonName = routeSeasonNameFromState(location.state);
  const setNavbarTitle = useContext(NavbarTitleContext);
  const [seasonName, setSeasonName] = useState<string | null>(routeSeasonName);
  const [seasonStartDate, setSeasonStartDate] = useState<string | null>(null);
  const [seasonSets, setSeasonSets] = useState<VaultSetSearchItem[] | null>(null);
  const [weeklySubmission, setWeeklySubmission] = useState<WeeklySubmission | null>(null);
  const [weeklySubmissionError, setWeeklySubmissionError] = useState<string | null>(null);
  const [currentWeekNumber, setCurrentWeekNumber] = useState(1);
  // In catch-up the Weekly Add can pick any week from 1 to this one; null outside catch-up.
  const [catchUpLastWeek, setCatchUpLastWeek] = useState<number | null>(null);
  // The weeks the player can save a Weekly Add to now, from the last submission the server sent (#451).
  const [openWeeks, setOpenWeeks] = useState<WeeklyAddOpenWeek[]>([]);
  const [isWeeklyAddOpen, setIsWeeklyAddOpen] = useState(false);
  const [isWeeklyImportOpen, setIsWeeklyImportOpen] = useState(false);
  const [weeklyDraftItems, setWeeklyDraftItems] = useState<WeeklyAddDraft>({});
  const [weeklyAddError, setWeeklyAddError] = useState<string | null>(null);
  const [isSavingWeeklyAdd, setIsSavingWeeklyAdd] = useState(false);
  const [weeklyAddNotice, setWeeklyAddNotice] = useState<string | null>(null);
  // The server writes a saved Weekly Add into the Season Pool, so each save asks the builder to re-fetch it.
  const [poolReloadKey, setPoolReloadKey] = useState(0);
  // The season decks that save fitted to the pool (#335), which the builder re-fetches with it.
  const [changedDeckIds, setChangedDeckIds] = useState<string[]>([]);
  // Bumped on every season or week change, so a save can tell when the page has moved on.
  const weeklyPeriodRef = useRef(0);
  // Set when the Weekly Add's own Week select changes the week, so the dialog stays open for it.
  const keepWeeklyAddOpenRef = useRef(false);
  // Set once the player picks a week; until then Weekly Add follows the newest open week.
  const weekChosenRef = useRef(false);
  const weekSelectId = useId();
  const startNoteId = useId();

  useEffect(() => {
    if (!seasonId) {
      return;
    }

    let isMounted = true;
    // The page stays mounted across seasons, so the picker must not search the previous season's sets.
    setSeasonSets(null);
    setSeasonStartDate(null);
    setCatchUpLastWeek(null);
    setOpenWeeks([]);
    weekChosenRef.current = false;
    void loadSeason(seasonId)
      .then((season) => {
        if (isMounted) {
          setSeasonName(season.name);
          setSeasonStartDate(season.seasonStartDate);
          const lastWeek = season.inCatchUp ? catchUpCurrentWeek(season.seasonStartDate, season.seasonEndDate) : null;
          setCatchUpLastWeek(lastWeek);
          setCurrentWeekNumber(lastWeek ?? currentWeekFromStartDate(season.seasonStartDate));
          // Weekly intake accepts the primary set and every additional set.
          setSeasonSets(
            [season.selectedSet, ...season.additionalSelectedSets]
              .filter((set) => set !== null)
              .map((set) => ({ ...set, code: set.code.toUpperCase() }))
          );
        }
      })
      .catch(() => {
        if (isMounted) {
          setSeasonName(null);
          setSeasonSets([]);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [seasonId]);

  useEffect(() => {
    if (!seasonName) {
      return;
    }

    setNavbarTitle(seasonName);
    return () => setNavbarTitle(null);
  }, [seasonName, setNavbarTitle]);

  useEffect(() => {
    if (!seasonId) {
      return;
    }

    let isMounted = true;
    // The page stays mounted across seasons and weeks: drop the last period's picks so they never open
    // or save under this one, and keep Weekly Add shut until this period's submission loads.
    weeklyPeriodRef.current += 1;
    setWeeklySubmission(null);
    setWeeklyDraftItems({});
    setIsSavingWeeklyAdd(false);
    setWeeklySubmissionError(null);
    if (!keepWeeklyAddOpenRef.current) {
      setIsWeeklyAddOpen(false);
    }
    keepWeeklyAddOpenRef.current = false;
    setIsWeeklyImportOpen(false);
    void loadWeeklySubmission({ seasonId, weekNumber: currentWeekNumber })
      .then((submission) => {
        if (!isMounted) {
          return;
        }
        const { openWeeks: weeks } = submission.allowance;
        setOpenWeeks(weeks);
        const newestWeek = Math.max(0, ...weeks.map((week) => week.weekNumber));
        if (!weekChosenRef.current && newestWeek > 0 && newestWeek !== currentWeekNumber) {
          keepWeeklyAddOpenRef.current = true;
          setCurrentWeekNumber(newestWeek);
          return;
        }
        setWeeklySubmission(submission);
        setWeeklyDraftItems(draftItemsFromSubmission(submission));
      })
      .catch(() => {
        if (isMounted) {
          setWeeklySubmissionError("Weekly Add status is unavailable.");
        }
      });

    return () => {
      isMounted = false;
    };
  }, [seasonId, currentWeekNumber]);

  if (!seasonId) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">
          We could not determine which season workspace to open.
        </div>
      </section>
    );
  }

  const allowance = weeklySubmission?.allowance ?? null;
  const hasSavedPicks = (weeklySubmission?.items.length ?? 0) > 0;
  // Any open week with cards left or saved picks opens Weekly Add; saved picks can still be swapped.
  // Catch-up always opens it: the week picker inside may reach a past week that still has cards.
  const canOpenWeeklyAdd =
    catchUpLastWeek !== null || openWeeks.some((week) => week.eligible || week.submittedCards > 0);
  const openWeek = openWeeks.find((week) => week.weekNumber === allowance?.weekNumber) ?? null;
  // The league's start date is a New York day, like the sandbox clock's today.
  const initialPoolOpensOn = seasonStartDate !== null && todayDateString() < seasonStartDate ? seasonStartDate : null;
  const weeklyAddLabel = "Weekly Add";
  const draftTotal = Object.values(weeklyDraftItems).reduce((sum, item) => sum + item.quantity, 0);
  // The draft is the whole week and the server checks only the change, as _validate_allowance_for_delta does.
  const addedCards = draftTotal - (allowance?.submittedCards ?? 0);
  const overageMessage =
    allowance === null
      ? null
      : addedCards > allowance.remainingCards
        ? `Too many cards selected: ${allowance.remainingCards} left this week.`
        : addedCards > allowance.seasonRemainingCards
          ? `Too many cards selected: ${allowance.seasonRemainingCards} left this season.`
          : null;
  // byeCards is the pack before the season cap, so the cap can leave fewer cards allowed.
  const byeNote =
    allowance === null || allowance.byeCards <= 0
      ? ""
      : allowance.allowanceCards < allowance.byeCards
        ? " (includes the bye pack, cut by the season pack limit)"
        : " (includes 1 bye pack)";
  const canAddCards =
    allowance !== null &&
    allowance.allowanceCards > 0 &&
    allowance.remainingCards > 0 &&
    allowance.seasonRemainingCards > 0;
  // Saved picks keep the picker so they can still be changed.
  const showWeeklyAddPicker = canAddCards || hasSavedPicks;

  function openWeeklyAdd(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (!canOpenWeeklyAdd) {
      return;
    }
    setWeeklyAddError(null);
    setIsWeeklyAddOpen(true);
  }

  function chooseWeek(weekNumber: number) {
    if (weekNumber === currentWeekNumber) {
      return;
    }
    keepWeeklyAddOpenRef.current = true;
    weekChosenRef.current = true;
    setCurrentWeekNumber(weekNumber);
  }

  function saveWeeklyAdd() {
    if (!seasonId || overageMessage !== null) {
      return;
    }
    const items = Object.values(weeklyDraftItems).filter((item) => item.quantity > 0);
    const savePeriod = weeklyPeriodRef.current;
    const isStillThisPeriod = () => weeklyPeriodRef.current === savePeriod;
    setWeeklyAddError(null);
    setIsSavingWeeklyAdd(true);
    void upsertWeeklySubmission({
      seasonId,
      weekNumber: currentWeekNumber,
      items: items.map((item) => ({
        cardPrintingId: item.card.id,
        finish: item.finish,
        quantity: item.quantity
      }))
    })
      .then((submission) => {
        // A save that lands after a season or week change belongs to the old period: leave this one alone.
        if (!isStillThisPeriod()) {
          return;
        }
        setWeeklySubmission(submission);
        setWeeklyDraftItems(draftItemsFromSubmission(submission));
        setOpenWeeks(submission.allowance.openWeeks);
        setIsWeeklyAddOpen(false);
        setChangedDeckIds(submission.deckChanges.map((change) => change.deckId));
        setPoolReloadKey((key) => key + 1);
        const { allowanceCards, submittedCards, weekNumber } = submission.allowance;
        const saved = `Weekly Add saved: ${submittedCards} of ${allowanceCards} cards for ${weeklyAddWeekLabel(weekNumber)}`;
        setWeeklyAddNotice(
          submission.deckChanges.length === 0
            ? saved
            : [`${saved}.`, ...submission.deckChanges.map(deckChangeSentence)].join(" ")
        );
      })
      .catch((error: unknown) => {
        if (isStillThisPeriod()) {
          setWeeklyAddError(safeWeeklyAddError(error));
        }
      })
      .finally(() => {
        if (isStillThisPeriod()) {
          setIsSavingWeeklyAdd(false);
        }
      });
  }

  return (
    <>
      <Link className="button is-light psl-season-vault-back-link" state={{ seasonName }} to={`/seasons/${seasonId}`}>
        Back to season page
      </Link>
      <Link
        aria-describedby={initialPoolOpensOn ? startNoteId : undefined}
        aria-disabled={!canOpenWeeklyAdd}
        className="button is-light psl-season-vault-weekly-add-button"
        onClick={openWeeklyAdd}
        role="button"
        state={{ seasonName }}
        to={`/seasons/${seasonId}/season-vault-deck-builder`}
      >
        {weeklyAddLabel}
      </Link>
      {initialPoolOpensOn ? (
        <p className="help" id={startNoteId}>
          Initial pool opens {formatDate(initialPoolOpensOn)}
        </p>
      ) : null}
      {weeklySubmissionError ? <p className="help is-danger psl-season-vault-weekly-add-error">{weeklySubmissionError}</p> : null}
      {weeklyAddNotice ? (
        <ToastNotification onDismiss={() => setWeeklyAddNotice(null)} tone="success">
          {weeklyAddNotice}
        </ToastNotification>
      ) : null}
      <ConfirmationDialog
        actions={(
          <>
            <button
              className="button is-light"
              disabled={isSavingWeeklyAdd}
              onClick={() => setIsWeeklyAddOpen(false)}
              type="button"
            >
              Cancel
            </button>
            <button
              className="button is-light"
              disabled={!showWeeklyAddPicker || isSavingWeeklyAdd}
              onClick={() => setIsWeeklyImportOpen(true)}
              type="button"
            >
              Import
            </button>
            <button
              className="button is-primary"
              disabled={!showWeeklyAddPicker || overageMessage !== null || isSavingWeeklyAdd}
              onClick={saveWeeklyAdd}
              type="button"
            >
              {isSavingWeeklyAdd ? "Saving…" : "Save Weekly Add"}
            </button>
          </>
        )}
        closeAriaLabel="Close Weekly Add"
        headingId="weekly-add-title"
        isOpen={isWeeklyAddOpen}
        isPending={isSavingWeeklyAdd}
        onClose={() => setIsWeeklyAddOpen(false)}
        title="Weekly Add"
      >
        {weeklyAddError ? (
          <p className="notification is-danger is-light" role="alert">
            {weeklyAddError}
          </p>
        ) : null}
        {openWeeks.length > 0 ? (
          <div className="field">
            <label className="label" htmlFor={weekSelectId}>
              Week
            </label>
            <div className="select">
              <select
                disabled={isSavingWeeklyAdd}
                id={weekSelectId}
                onChange={(event) => chooseWeek(Number(event.target.value))}
                value={currentWeekNumber}
              >
                {openWeeks.map(({ weekNumber }) => (
                  <option key={weekNumber} value={weekNumber}>
                    {weeklyAddWeekLabel(weekNumber)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ) : null}
        {allowance ? (
          <div className="psl-weekly-add-allowance">
            <p>
              {weeklyAddWeekLabel(allowance.weekNumber)}: {allowance.allowanceCards} allowed
              {byeNote}, {allowance.submittedCards} used,{" "}
              {allowance.remainingCards} left.
            </p>
            {openWeek === null ? null : openWeek.closesAt === null ? (
              <p>Open until catch-up is finished</p>
            ) : (
              <p>Open until {formatMatchTime(lastOpenMinute(openWeek.closesAt))}</p>
            )}
            <p>
              Season: {allowance.seasonSubmittedCards} used, {allowance.seasonRemainingCards} left.
            </p>
            <p>
              Selected: {draftTotal} card{draftTotal === 1 ? "" : "s"}.
            </p>
          </div>
        ) : null}
        {overageMessage ? <p className="help is-danger">{overageMessage}</p> : null}
        {showWeeklyAddPicker ? (
          <WeeklyAddVault
            draftItems={weeklyDraftItems}
            onDraftItemsChange={setWeeklyDraftItems}
            seasonSets={seasonSets}
          />
        ) : weeklySubmission === null && weeklySubmissionError === null ? (
          <p role="status">Loading {weeklyAddWeekLabel(currentWeekNumber)}…</p>
        ) : (
          <p>Nothing to add this week.</p>
        )}
      </ConfirmationDialog>
      {/* Opened only from the Weekly Add dialog, so its allowance gate applies; a sibling, so keys never reach that dialog. */}
      {isWeeklyImportOpen && allowance ? (
        <ImportWizardDialog
          onClose={() => setIsWeeklyImportOpen(false)}
          weeklyAdd={{
            cardsLeftThisSeason: Math.max(0, allowance.seasonRemainingCards - addedCards),
            cardsLeftThisWeek: Math.max(0, allowance.remainingCards - addedCards),
            onConfirm: (rows) => setWeeklyDraftItems((current) => addImportedRows(current, rows)),
            seasonId
          }}
        />
      ) : null}
      <VaultDeckBuilderPage
        changedDeckIds={changedDeckIds}
        poolReloadKey={poolReloadKey}
        seasonId={seasonId}
        seasonSets={seasonSets ?? undefined}
        workspaceMode="season"
      />
    </>
  );
}

// These weekly intake rule messages are written for players; other 422s, like request validation, stay generic.
const WEEKLY_ADD_RULE_CODES = [
  "weekly_intake_not_open",
  "weekly_intake_window_closed",
  "weekly_intake_allowance_exceeded",
  "season_card_limit_exceeded",
  "card_not_in_selected_set",
  "card_printing_not_available",
  "finish_not_available"
];

function deckChangeSentence({ cardName, count, deckName, kind }: SeasonDeckChange): string {
  return kind === "replaced"
    ? `Replaced ${count} ${cardName} with its new version in ${deckName}.`
    : `Removed ${count} ${cardName} from ${deckName}: it's no longer in your pool.`;
}

function safeWeeklyAddError(error: unknown): string {
  const message =
    error instanceof ApiClientError && WEEKLY_ADD_RULE_CODES.includes(error.code ?? "") ? error.error?.message.trim() : "";
  return message || safeSeasonError(error, "Weekly Add could not be saved.");
}

function draftItemsFromSubmission(submission: WeeklySubmission): WeeklyAddDraft {
  return Object.fromEntries(
    submission.items.map((item) => [
      weeklyAddPickKey(item.card.id, item.finish),
      {
        card: { ...item.card, colorIdentity: [], colors: [], keywords: [], layout: null, power: null, toughness: null },
        finish: item.finish,
        quantity: item.quantity
      }
    ])
  );
}

// The server closes a week at closesAt (New York midnight), so it stays open through the minute before.
function lastOpenMinute(closesAt: string): Date {
  return new Date(Date.parse(closesAt) - 60_000);
}

function currentWeekFromStartDate(seasonStartDate: string | null): number {
  if (!seasonStartDate) {
    return 1;
  }
  const start = new Date(`${seasonStartDate}T00:00:00Z`).getTime();
  if (Number.isNaN(start)) {
    return 1;
  }
  // Whole days to today's league date, the day the server closes weeks on, not the UTC date.
  const today = new Date(`${todayDateString()}T00:00:00Z`).getTime();
  const elapsedDays = Math.floor((today - start) / 86_400_000);
  return Math.max(1, Math.floor(elapsedDays / 7) + 1);
}

// The current week capped at the regular season's last week, as _catch_up_current_week counts it.
function catchUpCurrentWeek(seasonStartDate: string | null, seasonEndDate: string | null): number {
  const currentWeek = currentWeekFromStartDate(seasonStartDate);
  if (!seasonStartDate || !seasonEndDate) {
    return currentWeek;
  }
  const regularSeasonDays = Math.floor(
    (new Date(`${seasonEndDate}T00:00:00Z`).getTime() - new Date(`${seasonStartDate}T00:00:00Z`).getTime()) / 86_400_000
  );
  return Number.isNaN(regularSeasonDays) ? currentWeek : Math.min(currentWeek, Math.floor(regularSeasonDays / 7) + 1);
}

function routeSeasonNameFromState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("seasonName" in state)) {
    return null;
  }

  const seasonName = (state as { seasonName?: unknown }).seasonName;
  return typeof seasonName === "string" && seasonName.trim() ? seasonName : null;
}
