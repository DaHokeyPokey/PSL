import { type MouseEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { loadSeason } from "../../api/seasons";
import {
  loadWeeklySubmission,
  upsertWeeklySubmission,
  type SeasonDeckChange,
  type WeeklyAddLockedWeek,
  type WeeklyAddOpenWeek,
  type WeeklySubmission,
  type WeeklySubmissionAllowance
} from "../../api/vault";
import { formatDate, formatLeagueDay, formatMatchTime } from "../../app/formatTime";
import { todayDateString } from "../../app/sandboxClock";
import {
  ANNOUNCEMENT_LOST_NOTE,
  announce,
  openViewerWindow,
  useAnnouncements,
  WindowBlockedNote
} from "../../app/viewerWindows";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ToastNotification } from "../../components/ToastNotification";
import { useConfirmAction } from "../../components/useConfirmAction";
import { safeSeasonError } from "../seasons/seasonErrors";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { ImportWizardDialog } from "../vault/ImportWizardDialog";
import type { VaultSetSearchItem } from "../vault/vaultDeckBuilderTypes";
import { addImportedRows, WeeklyAddVault, weeklyAddPickKey, type WeeklyAddDraft } from "./WeeklyAddVault";

// The newest open week, or the newest locked one when none is open.
function newestWeekNumber({ lockedWeeks, openWeeks }: WeeklySubmissionAllowance): number {
  return Math.max(0, ...(openWeeks.length > 0 ? openWeeks : lockedWeeks).map((week) => week.weekNumber));
}

/**
 * A season's Weekly Add button and dialog, shared by the season workspace and the Vault's Season Pool
 * module (#471). It loads the season and its Weekly Add only once it has a season id, and each save asks
 * the deck builder to reload the Season Pool and the season decks the save changed.
 */
export function useWeeklyAdd(
  seasonId: string | undefined,
  initialSeasonName: string | null,
  // Set in the Weekly Add's own window (#475): always open, on the opener's week when it sent one.
  inWindow?: { week: number | null }
) {
  const windowWeek = inWindow?.week ?? null;
  const [seasonName, setSeasonName] = useState<string | null>(initialSeasonName);
  const [seasonStartDate, setSeasonStartDate] = useState<string | null>(null);
  const [seasonSets, setSeasonSets] = useState<VaultSetSearchItem[] | null>(null);
  // Only an active member saves a Weekly Add (#632): the button goes once the season says the viewer is not one.
  // Null while the season loads, so a member's Weekly Add still opens before then.
  const [isMember, setIsMember] = useState<boolean | null>(null);
  const [weeklySubmission, setWeeklySubmission] = useState<WeeklySubmission | null>(null);
  const [weeklySubmissionError, setWeeklySubmissionError] = useState<string | null>(null);
  const [currentWeekNumber, setCurrentWeekNumber] = useState(windowWeek ?? 1);
  // In catch-up the Weekly Add can pick any week from 1 to this one; null outside catch-up.
  const [catchUpLastWeek, setCatchUpLastWeek] = useState<number | null>(null);
  // The weeks the player can save a Weekly Add to now, from the last submission the server sent (#451).
  const [openWeeks, setOpenWeeks] = useState<WeeklyAddOpenWeek[]>([]);
  // The weeks that locked since they opened: listed, and opened read-only (#527).
  const [lockedWeeks, setLockedWeeks] = useState<WeeklyAddLockedWeek[]>([]);
  const [isWeeklyAddDialogOpen, setIsWeeklyAddOpen] = useState(false);
  const isWeeklyAddOpen = inWindow !== undefined || isWeeklyAddDialogOpen;
  // Set when the in-page dialog stands in for a window the browser blocked.
  const [isWeeklyAddWindowBlocked, setIsWeeklyAddWindowBlocked] = useState(false);
  // Bumped when another page or window saved this season's Weekly Add, so the allowance loads again.
  const [submissionReloadKey, setSubmissionReloadKey] = useState(0);
  const [isWeeklyImportOpen, setIsWeeklyImportOpen] = useState(false);
  const [weeklyDraftItems, setWeeklyDraftItems] = useState<WeeklyAddDraft>({});
  const { confirmAction, confirmElements, showSuccess } = useConfirmAction();
  const [isSavingWeeklyAdd, setIsSavingWeeklyAdd] = useState(false);
  const [weeklyAddNotice, setWeeklyAddNotice] = useState<string | null>(null);
  // The server writes a saved Weekly Add into the Season Pool, so each save asks the builder to re-fetch it.
  const [poolReloadKey, setPoolReloadKey] = useState(0);
  // The season decks that save fitted to the pool (#335), which the builder re-fetches with it.
  const [changedDeckIds, setChangedDeckIds] = useState<string[]>([]);
  // Bumped on every season or week change, so a save can tell when the page has moved on.
  const weeklyPeriodRef = useRef(0);
  // Orders a Weekly Add's loads, refreshes and saves (#475): each takes the next number; the last one taken in is kept.
  const submissionSequenceRef = useRef(0);
  const submissionTakenRef = useRef(0);
  // Set when the Weekly Add's own Week select changes the week, so the dialog stays open for it.
  const keepWeeklyAddOpenRef = useRef(false);
  // Set once the player picks a week, or the window opens on one; until then Weekly Add follows the newest open week.
  const weekChosenRef = useRef(windowWeek !== null);
  const weekSelectId = useId();
  const noteId = useId();

  useEffect(() => {
    if (!seasonId) {
      return;
    }

    let isMounted = true;
    // The page stays mounted across seasons, so the picker must not search the previous season's sets.
    setSeasonSets(null);
    setSeasonStartDate(null);
    setIsMember(null);
    setCatchUpLastWeek(null);
    setOpenWeeks([]);
    setLockedWeeks([]);
    weekChosenRef.current = windowWeek !== null;
    void loadSeason(seasonId)
      .then((season) => {
        if (isMounted) {
          setSeasonName(season.name);
          setSeasonStartDate(season.seasonStartDate);
          setIsMember(season.userIsParticipant);
          // The server works out the week, on the clock and dates it closes weeks by (#461).
          setCatchUpLastWeek(season.inCatchUp ? season.weeklyAddCurrentWeek : null);
          if (windowWeek === null) {
            setCurrentWeekNumber(season.weeklyAddCurrentWeek);
          }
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
  }, [seasonId, windowWeek]);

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
    // A refresh or save taken in while this load is out is newer, as in refreshOpenSubmission.
    const sequence = ++submissionSequenceRef.current;
    void loadWeeklySubmission({ seasonId, weekNumber: currentWeekNumber })
      .then((submission) => {
        if (!isMounted || sequence < submissionTakenRef.current) {
          return;
        }
        submissionTakenRef.current = sequence;
        showWeeks(submission.allowance);
        const newestWeek = newestWeekNumber(submission.allowance);
        if (!weekChosenRef.current && newestWeek > 0 && newestWeek !== currentWeekNumber) {
          keepWeeklyAddOpenRef.current = true;
          setCurrentWeekNumber(newestWeek);
          return;
        }
        setWeeklySubmission(submission);
        setWeeklyDraftItems(draftItemsFromSubmission(submission));
      })
      .catch(() => {
        if (isMounted && sequence >= submissionTakenRef.current) {
          setWeeklySubmissionError("Weekly Add status is unavailable.");
        }
      });

    return () => {
      isMounted = false;
    };
  }, [seasonId, currentWeekNumber, submissionReloadKey]);

  // A save in another page or window (the Weekly Add's own, #475) changed this season's pool, decks and allowance.
  // An open dialog or window loads the allowance again without starting over, so the player's picks stay.
  useAnnouncements((message) => {
    if (message.type !== "season-pool-changed" || message.seasonId !== seasonId) {
      return;
    }
    setChangedDeckIds(message.deckIds);
    setPoolReloadKey((key) => key + 1);
    if (isWeeklyAddOpen) {
      refreshOpenSubmission(seasonId);
    } else {
      setSubmissionReloadKey((key) => key + 1);
    }
  });

  // The saved picks and allowance as the server has them now; picks the player changed and has not saved stay.
  // A refresh answer older than the last refresh or save taken in is stale, and dropped. With `followNewestWeek`
  // it moves to a week opened since, as the first load does, unless the Weekly Add is open or holds unsaved picks
  // by the time it answers: those keep their week (#704).
  function refreshOpenSubmission(refreshSeasonId: string, followNewestWeek = false) {
    const period = weeklyPeriodRef.current;
    const sequence = ++submissionSequenceRef.current;
    void loadWeeklySubmission({ seasonId: refreshSeasonId, weekNumber: currentWeekNumber }).then(
      (submission) => {
        if (weeklyPeriodRef.current !== period || sequence < submissionTakenRef.current) {
          return;
        }
        submissionTakenRef.current = sequence;
        setWeeklySubmissionError(null);
        showWeeks(submission.allowance);
        const newestWeek = newestWeekNumber(submission.allowance);
        const mayMoveWeek =
          followNewestWeek && !weekChosenRef.current && !isWeeklyAddOpenRef.current && !picksDifferRef.current;
        if (mayMoveWeek && newestWeek > 0 && newestWeek !== currentWeekNumber) {
          setCurrentWeekNumber(newestWeek);
          return;
        }
        setWeeklySubmission(submission);
        if (!picksDifferRef.current) {
          setWeeklyDraftItems(draftItemsFromSubmission(submission));
        }
      },
      // The open picks keep the allowance they show; their save is checked against the server's.
      () => undefined
    );
  }

  // The page came back into view (#704): a result entered since can open or lock a week, so the allowance, its
  // weeks and deadline load again in place. An open Weekly Add keeps its week and unsaved picks.
  function refresh() {
    if (seasonId) {
      refreshOpenSubmission(seasonId, !isWeeklyAddOpen);
    }
  }

  function showWeeks({ lockedWeeks: locked, openWeeks: open }: WeeklySubmissionAllowance) {
    setOpenWeeks(open);
    setLockedWeeks(locked);
  }

  const allowance = weeklySubmission?.allowance ?? null;
  const hasSavedPicks = (weeklySubmission?.items.length ?? 0) > 0;
  // Any week opens Weekly Add: an open one to add to, a locked one to see read-only (#527).
  // Catch-up always opens it: the week picker inside may reach a past week that still has cards.
  const canOpenWeeklyAdd = catchUpLastWeek !== null || openWeeks.length > 0 || lockedWeeks.length > 0;
  const openWeek = openWeeks.find((week) => week.weekNumber === allowance?.weekNumber) ?? null;
  // A locked week shows what was added, and takes no changes (#527).
  const isLockedWeek = lockedWeeks.some((week) => week.weekNumber === allowance?.weekNumber);
  const listedWeeks = [
    ...openWeeks.map(({ weekNumber }) => ({ isLocked: false, weekNumber })),
    ...lockedWeeks.map(({ weekNumber }) => ({ isLocked: true, weekNumber }))
  ].sort((first, second) => first.weekNumber - second.weekNumber);
  // The league's start date is a New York day, like the sandbox clock's today.
  const initialPoolOpensOn = seasonStartDate !== null && todayDateString() < seasonStartDate ? seasonStartDate : null;
  // The line under the button: when the initial pool opens, or why a loaded Weekly Add is shut (#522).
  // Nothing while the season or the status loads, so it never flashes; a status error says it instead.
  const buttonNote = initialPoolOpensOn
    ? `Initial pool opens ${formatDate(initialPoolOpensOn)}`
    : !canOpenWeeklyAdd && weeklySubmission !== null && seasonSets !== null && weeklySubmissionError === null
      ? "No Weekly Add is open. Your next one opens when a result for your next match is entered, or when your bye week starts."
      : null;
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
  // Saved picks keep the picker so they can still be changed, unless the week is locked.
  const showWeeklyAddPicker = !isLockedWeek && (canAddCards || hasSavedPicks);
  // A changed winner can leave a week over its allowance (#527): its cards stay, and it takes no more.
  const overAllowance = allowance === null ? 0 : allowance.submittedCards - allowance.allowanceCards;

  // The picks differ from the saved ones.
  const savedPicks = weeklySubmission ? draftItemsFromSubmission(weeklySubmission) : {};
  const picksDiffer = Object.keys({ ...savedPicks, ...weeklyDraftItems }).some(
    (key) => (weeklyDraftItems[key]?.quantity ?? 0) !== (savedPicks[key]?.quantity ?? 0)
  );
  // Read when a reload lands, so it never replaces picks the player changed while it was out,
  // nor moves a Weekly Add opened while it was out to another week.
  const picksDifferRef = useRef(false);
  const isWeeklyAddOpenRef = useRef(isWeeklyAddOpen);
  useEffect(() => {
    picksDifferRef.current = picksDiffer;
    isWeeklyAddOpenRef.current = isWeeklyAddOpen;
  });

  // Its own window (#475); the in-page dialog when the browser blocks it or the screen is narrow.
  function openWeeklyAdd(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (!canOpenWeeklyAdd || !seasonId) {
      return;
    }
    const outcome = openViewerWindow(
      "weekly-add",
      `/window/seasons/${encodeURIComponent(seasonId)}/weekly-add?week=${currentWeekNumber}`
    );
    if (outcome !== "window") {
      setIsWeeklyAddWindowBlocked(outcome === "blocked");
      setIsWeeklyAddOpen(true);
    }
  }

  const closeWeeklyAdd = inWindow ? () => window.close() : () => setIsWeeklyAddOpen(false);

  function chooseWeek(weekNumber: number) {
    if (weekNumber === currentWeekNumber) {
      return;
    }
    keepWeeklyAddOpenRef.current = true;
    weekChosenRef.current = true;
    setCurrentWeekNumber(weekNumber);
  }

  function confirmSaveWeeklyAdd() {
    if (!seasonId || overageMessage !== null) {
      return;
    }
    confirmAction({
      confirmLabel: "Save Weekly Add",
      message: `Save Weekly Add for ${weeklyAddWeekLabel(currentWeekNumber)}? ${draftTotal} of ${allowance?.allowanceCards ?? 0} cards.`,
      run: () => saveWeeklyAdd(seasonId),
      title: "Save Weekly Add"
    });
  }

  // Run by the Save Weekly Add confirm step (#361): a rejected save throws its reason into that step.
  function saveWeeklyAdd(seasonId: string): Promise<null | void> {
    const items = Object.values(weeklyDraftItems).filter((item) => item.quantity > 0);
    const savePeriod = weeklyPeriodRef.current;
    const isStillThisPeriod = () => weeklyPeriodRef.current === savePeriod;
    setIsSavingWeeklyAdd(true);
    return upsertWeeklySubmission({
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
          return null;
        }
        // Newer than any refresh still out.
        submissionTakenRef.current = ++submissionSequenceRef.current;
        setWeeklySubmission(submission);
        setWeeklyDraftItems(draftItemsFromSubmission(submission));
        showWeeks(submission.allowance);
        setIsWeeklyAddOpen(false);
        const deckIds = submission.deckChanges.map((change) => change.deckId);
        setChangedDeckIds(deckIds);
        setPoolReloadKey((key) => key + 1);
        // Every other open PSL page and window reloads the pool, these decks and the allowance (#475).
        const isAnnounced = announce({ deckIds, seasonId, type: "season-pool-changed" });
        const { allowanceCards, submittedCards, weekNumber } = submission.allowance;
        const saved = `Weekly Add saved: ${submittedCards} of ${allowanceCards} cards for ${weeklyAddWeekLabel(weekNumber)}`;
        const notes = [...submission.deckChanges.map(deckChangeSentence), ...(isAnnounced ? [] : [ANNOUNCEMENT_LOST_NOTE])];
        setWeeklyAddNotice(notes.length === 0 ? saved : [`${saved}.`, ...notes].join(" "));
      })
      .catch((error: unknown) => {
        if (!isStillThisPeriod()) {
          return null;
        }
        throw new Error(safeSeasonError(error, "Weekly Add could not be saved."));
      })
      .finally(() => {
        if (isStillThisPeriod()) {
          setIsSavingWeeklyAdd(false);
        }
      });
  }

  // The button with its note and status error; the season workspace pins it to the page top.
  // Home's card link gives its own label (#783).
  function renderButton(className: string, label: ReactNode = "Weekly Add"): ReactNode {
    if (isMember === false) {
      return null;
    }
    return (
      <>
        <Link
          aria-describedby={buttonNote ? noteId : undefined}
          aria-disabled={!canOpenWeeklyAdd}
          className={className}
          onClick={openWeeklyAdd}
          role="button"
          state={{ seasonName }}
          to={`/seasons/${seasonId}/season-vault-deck-builder`}
        >
          {label}
        </Link>
        {buttonNote ? (
          <p className="help" id={noteId}>
            {buttonNote}
          </p>
        ) : null}
        {weeklySubmissionError ? <p className="help is-danger psl-season-vault-weekly-add-error">{weeklySubmissionError}</p> : null}
      </>
    );
  }

  const dialogs = (
    <>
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
              onClick={closeWeeklyAdd}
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
              onClick={confirmSaveWeeklyAdd}
              type="button"
            >
              {isSavingWeeklyAdd ? "Saving…" : "Save Weekly Add"}
            </button>
          </>
        )}
        closeAriaLabel="Close Weekly Add"
        headingId="weekly-add-title"
        inWindow={inWindow !== undefined}
        isOpen={isWeeklyAddOpen}
        isPending={isSavingWeeklyAdd}
        onClose={closeWeeklyAdd}
        title="Weekly Add"
      >
        {isWeeklyAddWindowBlocked && !inWindow ? <WindowBlockedNote /> : null}
        {listedWeeks.length > 0 ? (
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
                {listedWeeks.map(({ isLocked, weekNumber }) => (
                  <option key={weekNumber} value={weekNumber}>
                    {weeklyAddWeekLabel(weekNumber)}
                    {isLocked ? " (locked)" : ""}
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
              {byeNote}, {allowance.submittedCards} used
              {overAllowance > 0 ? ` (${overAllowance} over)` : ""},{" "}
              {allowance.remainingCards} left.
            </p>
            {openWeek === null ? null : <p>{weekDeadline(openWeek)}</p>}
            {isLockedWeek ? (
              <p>
                {weeklyAddWeekLabel(allowance.weekNumber)} is locked:{" "}
                {/* Pre-Week 1 locks when Week 1 ends; every other week when the next match starts. */}
                {allowance.weekNumber === 1 ? "Week 1 is over." : "your next match has started."}
              </p>
            ) : null}
            <p>
              Season: {allowance.seasonSubmittedCards} used, {allowance.seasonRemainingCards} left.
            </p>
            <p>
              Selected: {draftTotal} card{draftTotal === 1 ? "" : "s"}.
            </p>
          </div>
        ) : null}
        {overageMessage ? <p className="help is-danger">{overageMessage}</p> : null}
        {isLockedWeek && weeklySubmission !== null ? (
          weeklySubmission.items.length > 0 ? (
            <ul className="psl-weekly-add-locked-items">
              {weeklySubmission.items.map((item) => (
                <li key={weeklyAddPickKey(item.card.id, item.finish)}>
                  {item.quantity} × {item.card.name}
                  {item.finish === "nonfoil" ? "" : ` (${item.finish})`}
                </li>
              ))}
            </ul>
          ) : (
            <p>No cards were added this week.</p>
          )
        ) : showWeeklyAddPicker ? (
          <WeeklyAddVault
            confirmAction={confirmAction}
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
      {isWeeklyImportOpen && allowance && seasonId ? (
        <ImportWizardDialog
          onClose={() => setIsWeeklyImportOpen(false)}
          weeklyAdd={{
            cardsLeftThisSeason: Math.max(0, allowance.seasonRemainingCards - addedCards),
            cardsLeftThisWeek: Math.max(0, allowance.remainingCards - addedCards),
            onConfirm: (rows) => {
              setWeeklyDraftItems((current) => addImportedRows(current, rows));
              const added = rows.reduce((total, row) => total + row.quantity, 0);
              showSuccess(`${added === 1 ? "1 card" : `${added} cards`} added to Weekly Add. Save Weekly Add to keep this.`);
            },
            seasonId
          }}
        />
      ) : null}
      {confirmElements}
    </>
  );

  return {
    // The Weekly Add week's allowance and, while it is open, when it closes: the season page's Weekly Add card (#704).
    allowance,
    changedDeckIds,
    deadline: openWeek === null ? null : weekDeadline(openWeek),
    dialogs,
    // An open Weekly Add whose picks differ from the saved ones warns before leaving (#361).
    isDirty: isWeeklyAddOpen && picksDiffer,
    refresh,
    poolReloadKey,
    renderButton,
    seasonName,
    seasonSets,
    weekNumber: currentWeekNumber
  };
}

function deckChangeSentence({ cardName, count, deckName, kind }: SeasonDeckChange): string {
  return kind === "replaced"
    ? `Replaced ${count} ${cardName} with its new version in ${deckName}.`
    : `Removed ${count} ${cardName} from ${deckName}: it's no longer in your pool.`;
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

// The server closes a week at closesAt, so it stays open through the minute before.
function lastOpenMinute(closesAt: string): Date {
  return new Date(Date.parse(closesAt) - 60_000);
}

// When the server locks an open week (#331, #527), as the players say it.
function weekDeadline({ closesAt, closesWith }: WeeklyAddOpenWeek): string {
  if (closesWith === "catch_up") {
    return "Open until catch-up is finished";
  }
  if (closesWith === "first_playoff_match") {
    return "Open until your first playoff match";
  }
  if (closesAt === null || closesWith === "next_match") {
    return "Open until your next match starts";
  }
  if (closesWith === "agreed_time") {
    return `Open until your next match: ${formatMatchTime(closesAt)}`;
  }
  // A date agreed without a time locks the week at 12:00 AM New York that day.
  if (closesWith === "agreed_date") {
    return `Open until the end of ${formatLeagueDay(lastOpenMinute(closesAt))}`;
  }
  return `Open until ${formatMatchTime(lastOpenMinute(closesAt))}`;
}
