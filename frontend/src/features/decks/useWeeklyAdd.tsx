import { Lock, Upload } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import { loadSeason, type SeasonDetail } from "../../api/seasons";
import {
  loadWeeklySubmission,
  upsertWeeklySubmission,
  type SeasonDeckChange,
  type WeeklyAddLockedWeek,
  type WeeklyAddOpenWeek,
  type WeeklySubmission,
  type WeeklySubmissionAllowance
} from "../../api/vault";
import { countLabel, formatCount } from "../../app/formatCount";
import { addDays, formatDate, formatLeagueDay, formatMatchTime, formatShortDate } from "../../app/formatTime";
import { todayDateString } from "../../app/sandboxClock";
import {
  ANNOUNCEMENT_LOST_NOTE,
  announce,
  openViewerWindow,
  useAnnouncements,
  WindowBlockedNote
} from "../../app/viewerWindows";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { Meter } from "../../components/Meter";
import { ToastNotification } from "../../components/ToastNotification";
import { type ConfirmActionRequest, useConfirmAction } from "../../components/useConfirmAction";
import { useRefreshOnReturn } from "../../components/useRefreshOnReturn";
import { safeSeasonError } from "../seasons/seasonErrors";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";
import { ImportWizardDialog } from "../vault/ImportWizardDialog";
import { VaultCardInspector } from "../vault/VaultCardInspector";
import { formatDisplayLabel } from "../vault/VaultCardPresentation";
import type { VaultCardSummary, VaultSetSearchItem } from "../vault/vaultDeckBuilderTypes";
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
  inWindow?: { week: number | null },
  // Set by a page that read the season as over (#942): every week is locked at once, without waiting for the allowance.
  seasonEnded = false
) {
  const windowWeek = inWindow?.week ?? null;
  const [seasonName, setSeasonName] = useState<string | null>(initialSeasonName);
  const [seasonStartDate, setSeasonStartDate] = useState<string | null>(null);
  // The server locks every week once the season is over; null until the season loads.
  const [hasSeasonEnded, setHasSeasonEnded] = useState<boolean | null>(null);
  // An archived season's decks never change (#914); null until a season read says, and again while a later read is out
  // or after it failed.
  const [isSeasonArchived, setIsSeasonArchived] = useState<boolean | null>(null);
  // Counts the season reads, so only the newest one says whether the season is over or archived.
  const seasonReadRef = useRef(0);
  // Set when the newest season read failed, so the next Weekly Add answer reads the season again.
  const seasonReadFailedRef = useRef(false);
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
  // The locked weeks the season's last answer had, to tell when another locks; null until its first one.
  const shownLocksRef = useRef<number[] | null>(null);
  const [isWeeklyAddDialogOpen, setIsWeeklyAddOpen] = useState(false);
  const isWeeklyAddOpen = inWindow !== undefined || isWeeklyAddDialogOpen;
  // Set when the in-page dialog stands in for a window the browser blocked.
  const [isWeeklyAddWindowBlocked, setIsWeeklyAddWindowBlocked] = useState(false);
  // Bumped when another page or window saved this season's Weekly Add, so the allowance loads again.
  const [submissionReloadKey, setSubmissionReloadKey] = useState(0);
  const [isWeeklyImportOpen, setIsWeeklyImportOpen] = useState(false);
  const [weeklyDraftItems, setWeeklyDraftItems] = useState<WeeklyAddDraft>({});
  // The version of the saved picks the draft was built on, which its save sends (#809). It moves only when the draft
  // is replaced by the saved picks or comes to equal them: a refresh that keeps other unsaved picks must not make them
  // look built on the newest ones.
  const [draftVersion, setDraftVersion] = useState<string | null>(null);
  // The read after a refused save that failed, by its number in submissionSequenceRef; null once a later one is in.
  const [failedRead, setFailedRead] = useState<number | null>(null);
  const { awaitingRequest, cancelAction, confirmAction, confirmElements, showSuccess } = useConfirmAction({
    // Removing a pick has moved the focus by then; cancelling once a refresh took the pick out has not (#809).
    fallbackFocus: () => (document.activeElement === document.body ? weeklyAddPanel() : null)
  });
  // The last confirm step that changes or saves the week's picks.
  const editStepRef = useRef<ConfirmActionRequest | null>(null);
  const [inspectedCard, setInspectedCard] = useState<VaultCardSummary | null>(null);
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
  const noteId = useId();

  useEffect(() => {
    if (!seasonId) {
      return;
    }

    let isMounted = true;
    // The page stays mounted across seasons, so the picker must not search the previous season's sets.
    setSeasonSets(null);
    setSeasonStartDate(null);
    setHasSeasonEnded(null);
    setIsSeasonArchived(null);
    setIsMember(null);
    setCatchUpLastWeek(null);
    setOpenWeeks([]);
    setLockedWeeks([]);
    shownLocksRef.current = null;
    weekChosenRef.current = windowWeek !== null;
    seasonReadFailedRef.current = false;
    const seasonRead = ++seasonReadRef.current;
    void loadSeason(seasonId)
      .then((season) => {
        if (isMounted) {
          setSeasonName(season.name);
          setSeasonStartDate(season.seasonStartDate);
          if (seasonReadRef.current === seasonRead) {
            seasonReadFailedRef.current = false;
            setHasSeasonEnded(isSeasonOver(season));
            setIsSeasonArchived(season.status === "archived");
          }
          setIsMember(season.userIsParticipant);
          // The server works out the week, on the clock and dates it closes weeks by (#461).
          setCatchUpLastWeek(season.inCatchUp ? season.weeklyAddCurrentWeek : null);
          // Its Weekly Add may have loaded first: a week the player chose, opened here or changed picks on stays.
          if (!weekChosenRef.current && !isDialogOpenRef.current && !picksDifferRef.current) {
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
          if (seasonReadRef.current === seasonRead) {
            seasonReadFailedRef.current = true;
          }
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
    setDraftVersion(null);
    setFailedRead(null);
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
        showWeeks(seasonId, submission.allowance);
        const newestWeek = newestWeekNumber(submission.allowance);
        if (!weekChosenRef.current && newestWeek > 0 && newestWeek !== currentWeekNumber) {
          keepWeeklyAddOpenRef.current = true;
          setCurrentWeekNumber(newestWeek);
          return;
        }
        setWeeklySubmission(submission);
        showSavedPicks(submission);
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

  function showSavedPicks(submission: WeeklySubmission) {
    setWeeklyDraftItems(draftItemsFromSubmission(submission));
    setDraftVersion(submission.version);
  }

  // The saved picks and allowance as the server has them now; picks the player changed and has not saved stay.
  // A refresh answer older than the last refresh or save taken in is stale, and dropped. With `followNewestWeek`
  // it moves to a week opened since, as the first load does, unless the Weekly Add is open or holds unsaved picks
  // by the time it answers: those keep their week (#704). With `tellFailure`, a failed one offers to try again.
  function refreshOpenSubmission(refreshSeasonId: string, { followNewestWeek = false, tellFailure = false } = {}) {
    const period = weeklyPeriodRef.current;
    const sequence = ++submissionSequenceRef.current;
    void loadWeeklySubmission({ seasonId: refreshSeasonId, weekNumber: currentWeekNumber }).then(
      (submission) => {
        if (weeklyPeriodRef.current !== period || sequence < submissionTakenRef.current) {
          return;
        }
        submissionTakenRef.current = sequence;
        setWeeklySubmissionError(null);
        // One sent before the failed read may hold the picks from before the refusal.
        setFailedRead((failed) => (failed !== null && sequence < failed ? failed : null));
        showWeeks(refreshSeasonId, submission.allowance);
        const newestWeek = newestWeekNumber(submission.allowance);
        const mayMoveWeek =
          followNewestWeek && !weekChosenRef.current && !isWeeklyAddOpenRef.current && !picksDifferRef.current;
        if (mayMoveWeek && newestWeek > 0 && newestWeek !== currentWeekNumber) {
          setCurrentWeekNumber(newestWeek);
          return;
        }
        setWeeklySubmission(submission);
        if (!picksDifferRef.current) {
          showSavedPicks(submission);
        }
      },
      // The open picks keep the allowance they show; their save is checked against the server's.
      () => {
        if (tellFailure && weeklyPeriodRef.current === period && sequence >= submissionTakenRef.current) {
          setFailedRead(sequence);
        }
      }
    );
  }

  // The page came back into view (#704): a result entered since can open or lock a week, so the allowance, its
  // weeks and deadline load again in place. An open Weekly Add keeps its week and unsaved picks. Every page with a
  // Weekly Add, and its own window, does so on each return to the tab (#943).
  function refresh() {
    if (seasonId) {
      refreshOpenSubmission(seasonId, { followNewestWeek: !isWeeklyAddOpen });
    }
  }
  useRefreshOnReturn(refresh);

  function showWeeks(answeredSeasonId: string, { lockedWeeks: locked, openWeeks: open }: WeeklySubmissionAllowance) {
    const shownLocks = shownLocksRef.current;
    shownLocksRef.current = locked.map((week) => week.weekNumber);
    setOpenWeeks(open);
    setLockedWeeks(locked);
    const hasNewLock =
      shownLocks !== null && !shownLocksRef.current.every((weekNumber) => shownLocks.includes(weekNumber));
    // A failed read leaves the season unknown, so this answer reads it again.
    if (!hasNewLock && !seasonReadFailedRef.current) {
      return;
    }
    // The season's end locks its weeks too, so a new lock gives no reason until the season says whether it is over.
    setHasSeasonEnded(null);
    // So does archiving: its decks don't change until the season says it isn't archived (#914).
    setIsSeasonArchived(null);
    seasonReadFailedRef.current = false;
    const seasonRead = ++seasonReadRef.current;
    void loadSeason(answeredSeasonId).then(
      (season) => {
        if (seasonReadRef.current === seasonRead) {
          setHasSeasonEnded(isSeasonOver(season));
          setIsSeasonArchived(season.status === "archived");
        }
      },
      () => {
        if (seasonReadRef.current === seasonRead) {
          seasonReadFailedRef.current = true;
        }
      }
    );
  }

  const allowance = weeklySubmission?.allowance ?? null;
  const hasSavedPicks = (weeklySubmission?.items.length ?? 0) > 0;
  // Any week opens Weekly Add: an open one to add to, a locked one to see read-only (#527).
  // Catch-up always opens it: the week picker inside may reach a past week that still has cards.
  const canOpenWeeklyAdd = catchUpLastWeek !== null || openWeeks.length > 0 || lockedWeeks.length > 0;
  const openWeek = seasonEnded ? null : (openWeeks.find((week) => week.weekNumber === allowance?.weekNumber) ?? null);
  // A locked week shows what was added, and takes no changes (#527).
  const isLockedWeek = seasonEnded || lockedWeeks.some((week) => week.weekNumber === currentWeekNumber);
  const isOpenWeek = !seasonEnded && openWeeks.some((week) => week.weekNumber === currentWeekNumber);
  // Neither: a withdrawn result took the week away while it was shown. It stays listed, so its picks keep their name.
  const isClosedWeek = weeklySubmission !== null && !isOpenWeek && !isLockedWeek;
  // In neither list, as a withdrawn result or, at the season's end, a cancelled match leaves it (#942): the Week list
  // keeps it once, so the select stays on it.
  const isUnlistedWeek =
    weeklySubmission !== null &&
    ![...openWeeks, ...lockedWeeks].some((week) => week.weekNumber === currentWeekNumber);
  const listedWeeks = [
    ...openWeeks.map(({ closesWith, weekNumber }) => ({
      note: seasonEnded
        ? " (locked)"
        : weekDates(weekNumber, seasonStartDate) + (closesWith === "commissioner" ? " (reopened)" : ""),
      weekNumber
    })),
    ...lockedWeeks.map(({ weekNumber }) => ({ note: " (locked)", weekNumber })),
    ...(isUnlistedWeek ? [{ note: seasonEnded ? " (locked)" : " (not open)", weekNumber: currentWeekNumber }] : [])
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
  // The week and the season each have a limit; the tighter one decides how many more cards fit.
  const cardsLeft = allowance === null ? 0 : Math.min(allowance.remainingCards, allowance.seasonRemainingCards);
  const overageMessage =
    allowance === null || !isOpenWeek || addedCards <= cardsLeft
      ? null
      : `Too many cards selected: ${cardsLeft} left this ${cardsLeft === allowance.remainingCards ? "week" : "season"}. ` +
        `Remove ${countLabel(addedCards - cardsLeft, "card")} to save.`;
  // byeCards is the pack before the season cap, so the cap can leave fewer cards allowed.
  const byeNote =
    allowance === null || allowance.byeCards <= 0
      ? null
      : allowance.allowanceCards < allowance.byeCards
        ? "The allowance includes the bye pack, cut by the season pack limit."
        : "The allowance includes 1 bye pack.";
  const canAddCards =
    allowance !== null &&
    allowance.allowanceCards > 0 &&
    allowance.remainingCards > 0 &&
    allowance.seasonRemainingCards > 0;
  // Saved picks keep the picker so they can still be changed, while the week is open.
  const showWeeklyAddPicker = isOpenWeek && (canAddCards || hasSavedPicks);
  // A changed winner can leave a week over its allowance (#527): its cards stay, and it takes no more.
  const overAllowance = allowance === null ? 0 : allowance.submittedCards - allowance.allowanceCards;

  // The picks differ from the saved ones.
  const savedPicks = weeklySubmission ? draftItemsFromSubmission(weeklySubmission) : {};
  const picksDiffer = Object.keys({ ...savedPicks, ...weeklyDraftItems }).some(
    (key) => (weeklyDraftItems[key]?.quantity ?? 0) !== (savedPicks[key]?.quantity ?? 0)
  );
  // Another window or device saved the week since, so the server refuses to save these over it (#809).
  const isDraftStale =
    isOpenWeek && picksDiffer && weeklySubmission !== null && weeklySubmission.version !== draftVersion;
  const hasFailedRead = isOpenWeek && failedRead !== null;
  // A refresh or the player's own changes can make the picks equal the saved ones.
  useEffect(() => {
    if (weeklySubmission !== null && !picksDiffer) {
      setDraftVersion(weeklySubmission.version);
    }
  }, [picksDiffer, weeklySubmission]);
  // Read when a reload lands, so it never replaces picks the player changed while it was out,
  // nor moves a Weekly Add opened while it was out to another week.
  const picksDifferRef = useRef(false);
  const isWeeklyAddOpenRef = useRef(isWeeklyAddOpen);
  const isDialogOpenRef = useRef(false);
  useEffect(() => {
    picksDifferRef.current = picksDiffer;
    isWeeklyAddOpenRef.current = isWeeklyAddOpen;
    isDialogOpenRef.current = isWeeklyAddDialogOpen;
  });
  // An import or a step that changes or saves the picks goes with the picker it opened from, so a week that closed
  // takes no more changes (#702); a save already sent stays until it answers. The opener is gone or disabled by then,
  // so the Weekly Add takes the focus.
  useLayoutEffect(() => {
    const isEditStepOpen = awaitingRequest !== null && awaitingRequest === editStepRef.current;
    if (showWeeklyAddPicker || !(isWeeklyImportOpen || isEditStepOpen)) {
      return;
    }
    setIsWeeklyImportOpen(false);
    if (isEditStepOpen) {
      cancelAction();
    }
    focusWeeklyAdd();
  }, [awaitingRequest, cancelAction, isWeeklyImportOpen, showWeeklyAddPicker]);
  // A week that closed keeps the player's picks, read-only, until they switch weeks or it opens again.
  const keptPicks = Object.entries(weeklyDraftItems).filter(([, item]) => item.quantity > 0);
  const weekLabel = weeklyAddWeekLabel(currentWeekNumber);
  const closedNote =
    !isLockedWeek && !isClosedWeek
      ? null
      : picksDiffer
        ? `Your changes to these picks aren't saved, because ${weekLabel} is no longer open. Switching weeks drops them.`
        : isClosedWeek && hasSavedPicks
          ? `${weekLabel} isn't open right now, so its picks can't change.`
          : null;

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
    const choose = () => {
      keepWeeklyAddOpenRef.current = true;
      weekChosenRef.current = true;
      setCurrentWeekNumber(weekNumber);
    };
    if (!picksDiffer) {
      choose();
      return;
    }
    // Another week's picks replace these, so it asks first, like leaving the page (#361).
    confirmAction({
      cancelLabel: "Stay",
      confirmLabel: "Switch without saving",
      danger: true,
      message: `Your picks for ${weeklyAddWeekLabel(currentWeekNumber)} aren't saved. Switching weeks drops them.`,
      run: () => {
        choose();
        return null;
      },
      title: "Switch weeks without saving?"
    });
  }

  function confirmEdit(request: ConfirmActionRequest) {
    editStepRef.current = request;
    confirmAction(request);
  }

  function confirmSaveWeeklyAdd() {
    if (!seasonId || overageMessage !== null) {
      return;
    }
    confirmEdit({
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
    const takenWhenSent = submissionTakenRef.current;
    setIsSavingWeeklyAdd(true);
    return upsertWeeklySubmission({
      seasonId,
      weekNumber: currentWeekNumber,
      items: items.map((item) => ({
        cardPrintingId: item.card.id,
        finish: item.finish,
        quantity: item.quantity
      })),
      version: draftVersion
    })
      .then((submission) => {
        // A save that lands after a season or week change belongs to the old period: leave this one alone.
        if (!isStillThisPeriod()) {
          return null;
        }
        // A refresh answered since the save was sent, or is still out, whichever of them started first.
        const hasOverlappingRefresh = submissionSequenceRef.current !== takenWhenSent;
        // Newer than any refresh still out.
        submissionTakenRef.current = ++submissionSequenceRef.current;
        setWeeklySubmission(submission);
        showSavedPicks(submission);
        setFailedRead(null);
        if (hasOverlappingRefresh) {
          // It may have seen a week lock after this save went through: the weeks shown stay until they load again.
          refreshOpenSubmission(seasonId);
        } else {
          showWeeks(seasonId, submission.allowance);
        }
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
        // Brings in the picks saved meanwhile, and with them the offer to load them; the player's own stay (#809).
        if (error instanceof ApiClientError && error.code === "weekly_submission_stale") {
          refreshOpenSubmission(seasonId, { tellFailure: true });
        }
        throw new Error(safeSeasonError(error, "Weekly Add could not be saved."));
      })
      .finally(() => {
        if (isStillThisPeriod()) {
          setIsSavingWeeklyAdd(false);
        }
      });
  }

  // The notice's one button, so it keeps the focus: it reads the saved picks again after a failed read, and only a
  // separate press replaces the player's picks with them (#809). The read can come in before a double-click's second
  // click or while Enter is held, so neither of those counts: `detail` here, `repeat` on the button.
  function loadSavedPicks(event: MouseEvent<HTMLButtonElement>) {
    if (!seasonId || weeklySubmission === null) {
      return;
    }
    if (hasFailedRead) {
      refreshOpenSubmission(seasonId, { tellFailure: true });
    } else if (event.detail <= 1) {
      showSavedPicks(weeklySubmission);
    }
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

  const cardsLeftThisWeek = allowance === null ? 0 : Math.max(0, allowance.remainingCards - addedCards);
  const Title = inWindow ? "h1" : "h2";
  // The one header row (#702): the week, how much of each limit the picks use, when the week closes, and the actions.
  // A locked week has its reason, one sentence and Close instead.
  const header = (
    <header className="psl-panel-header">
      <img alt="" src="/psl-symbol.png" />
      <Title className="psl-panel-title" id="weekly-add-title">
        Weekly Add
      </Title>
      {listedWeeks.length > 0 ? (
        <div className="select">
          <select
            aria-label="Week"
            disabled={isSavingWeeklyAdd}
            onChange={(event) => chooseWeek(Number(event.target.value))}
            value={currentWeekNumber}
          >
            {listedWeeks.map(({ note, weekNumber }) => (
              <option key={weekNumber} value={weekNumber}>
                {weeklyAddWeekLabel(weekNumber)}
                {note}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {allowance && !isLockedWeek ? (
        <>
          <AllowanceStat allowed={allowance.allowanceCards} label="This week" used={draftTotal} />
          <AllowanceStat
            allowed={allowance.seasonCardCap}
            label="Season"
            used={allowance.seasonSubmittedCards + addedCards}
          />
        </>
      ) : null}
      {openWeek === null ? null : <span className="psl-badge">{weekDeadline(openWeek)}</span>}
      {isLockedWeek ? (
        <span className="psl-badge is-locked">
          <Lock aria-hidden="true" className="psl-vault-icon" size={16} />
          {lockText(currentWeekNumber, seasonEnded || hasSeasonEnded)}
        </span>
      ) : null}
      {allowance && isLockedWeek ? (
        <p className="psl-weekly-add-sentence">
          <b>
            {formatCount(allowance.submittedCards)} of {formatCount(allowance.allowanceCards)}
          </b>{" "}
          added this week{overAllowance > 0 ? ` (${formatCount(overAllowance)} over)` : ""} ·{" "}
          <b>{formatCount(allowance.seasonRemainingCards)}</b> left for the season
        </p>
      ) : null}
      <div className="psl-panel-actions">
        {isLockedWeek ? (
          <button className="button" disabled={isSavingWeeklyAdd} onClick={closeWeeklyAdd} type="button">
            Close
          </button>
        ) : (
          <>
            <button className="button is-ghost" disabled={isSavingWeeklyAdd} onClick={closeWeeklyAdd} type="button">
              Cancel
            </button>
            <button
              className="button"
              disabled={!showWeeklyAddPicker || isSavingWeeklyAdd}
              onClick={() => setIsWeeklyImportOpen(true)}
              type="button"
            >
              <Upload aria-hidden="true" className="psl-vault-icon" size={16} />
              <span>Import</span>
            </button>
            <button
              className="button is-primary"
              disabled={!showWeeklyAddPicker || overageMessage !== null || isSavingWeeklyAdd}
              onClick={confirmSaveWeeklyAdd}
              type="button"
            >
              {isSavingWeeklyAdd ? "Saving…" : `Save Weekly Add · ${formatCount(draftTotal)}`}
            </button>
          </>
        )}
      </div>
    </header>
  );

  const dialogs = (
    <>
      {weeklyAddNotice ? (
        <ToastNotification onDismiss={() => setWeeklyAddNotice(null)} tone="success">
          {weeklyAddNotice}
        </ToastNotification>
      ) : null}
      <ConfirmationDialog
        header={header}
        headingId="weekly-add-title"
        inWindow={inWindow !== undefined}
        isOpen={isWeeklyAddOpen}
        isPending={isSavingWeeklyAdd}
        onClose={closeWeeklyAdd}
        title="Weekly Add"
      >
        {isDraftStale || hasFailedRead ? (
          <div className="psl-error-strip">
            <span role="status">
              This week&apos;s picks changed since the page loaded them, so your changes aren&apos;t saved.{" "}
              {hasFailedRead ? "The saved picks could not be loaded." : "Loading the saved picks drops your changes."}
            </span>
            <button
              className="button is-small"
              disabled={isSavingWeeklyAdd}
              onClick={loadSavedPicks}
              onKeyDown={(event) => {
                if (event.key === "Enter" && event.repeat) {
                  event.preventDefault();
                }
              }}
              ref={keepFocusInWeeklyAdd}
              type="button"
            >
              {hasFailedRead ? "Try again" : "Load saved picks"}
            </button>
          </div>
        ) : overageMessage || closedNote ? (
          <p className="psl-error-strip" role="status">
            {overageMessage ?? closedNote}
          </p>
        ) : null}
        {isWeeklyAddWindowBlocked && !inWindow ? <WindowBlockedNote /> : null}
        {showWeeklyAddPicker ? (
          <WeeklyAddVault
            allowanceNote={byeNote}
            cardsLeftThisWeek={cardsLeftThisWeek}
            confirmAction={confirmEdit}
            draftItems={weeklyDraftItems}
            // The window has no pop-up title, so its title is the h1 (#684).
            heading={inWindow ? "h2" : "h3"}
            onDraftItemsChange={setWeeklyDraftItems}
            onInspectCard={setInspectedCard}
            seasonSets={seasonSets}
          />
        ) : (
          <div className="psl-weekly-add-message">
            {weeklySubmission === null && weeklySubmissionError === null ? (
              <p role="status">Loading {weekLabel}…</p>
            ) : keptPicks.length > 0 ? (
              // Explicit role: Safari drops list semantics from an unstyled list.
              <ul className="psl-weekly-add-locked-items" role="list">
                {keptPicks.map(([key, item]) => (
                  <li key={key}>
                    <b>{item.quantity} ×</b> {item.card.name} <small>({formatDisplayLabel(item.finish)})</small>
                  </li>
                ))}
              </ul>
            ) : closedNote ? null : (
              <p>{isLockedWeek && weeklySubmission !== null ? "No cards were added this week." : "Nothing to add this week."}</p>
            )}
            {byeNote ? <p>{byeNote}</p> : null}
          </div>
        )}
      </ConfirmationDialog>
      {/* Opened only from the Weekly Add dialog, so its allowance gate applies; a sibling, so keys never reach that dialog. */}
      {isWeeklyImportOpen && allowance && seasonId ? (
        <ImportWizardDialog
          onClose={() => setIsWeeklyImportOpen(false)}
          weeklyAdd={{
            cardsLeftThisSeason: Math.max(0, allowance.seasonRemainingCards - addedCards),
            cardsLeftThisWeek,
            onConfirm: (rows) => {
              setWeeklyDraftItems((current) => addImportedRows(current, rows));
              const added = rows.reduce((total, row) => total + row.quantity, 0);
              showSuccess(`${added === 1 ? "1 card" : `${added} cards`} added to Weekly Add. Save Weekly Add to keep this.`);
            },
            seasonId
          }}
        />
      ) : null}
      {/* A sibling too, so its Escape and Tab stay its own. */}
      {inspectedCard ? <VaultCardInspector card={inspectedCard} onClose={() => setInspectedCard(null)} /> : null}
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
    isOpen: isWeeklyAddOpen,
    isSeasonArchived,
    poolReloadKey,
    renderButton,
    seasonName,
    seasonSets,
    weekNumber: currentWeekNumber
  };
}

function weeklyAddPanel(): HTMLElement | null {
  return document.getElementById("weekly-add-title")?.closest<HTMLElement>(".psl-headed-panel") ?? null;
}

function focusWeeklyAdd() {
  weeklyAddPanel()?.focus();
}

// The ref of a button that can go while it has the focus, by its own click or by a refresh (#809).
function keepFocusInWeeklyAdd(button: HTMLButtonElement) {
  return () => {
    if (document.activeElement === button) {
      focusWeeklyAdd();
    }
  };
}

// How much of one limit the picks use (#702): "This week 12 of 84 used", or "87 of 84 · 3 over" in red.
function AllowanceStat({ allowed, label, used }: { allowed: number; label: string; used: number }) {
  const isOver = used > allowed;
  return (
    <div className={isOver ? "psl-weekly-add-stat is-over" : "psl-weekly-add-stat"}>
      <span>
        {label}{" "}
        <b>
          {formatCount(used)} of {formatCount(allowed)}
        </b>
        {isOver ? ` · ${formatCount(used - allowed)} over` : " used"}
      </span>
      <Meter isOver={isOver} max={allowed} value={used} />
    </div>
  );
}

// " · Dec 6 – Dec 12" for Week N, the season's Nth week from its start date, as the server dates its rounds.
// Pre-Week 1 comes before the first of them.
function weekDates(weekNumber: number, seasonStartDate: string | null): string {
  if (weekNumber <= 1 || seasonStartDate === null) {
    return "";
  }
  const firstDay = addDays(seasonStartDate, 7 * (weekNumber - 2));
  return ` · ${formatShortDate(firstDay)} – ${formatShortDate(addDays(firstDay, 6))}`;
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
        card: { ...item.card, colorIdentity: [], keywords: [], layout: null, power: null, toughness: null },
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

function isSeasonOver({ status }: SeasonDetail): boolean {
  return status === "completed" || status === "archived";
}

// Why a week is locked (#527). The server sends no reason, so it stays out until the season says whether it is over:
// before that Pre-Week 1 locks when Week 1 ends, and every other week when the next match starts.
function lockText(weekNumber: number, hasSeasonEnded: boolean | null): string {
  if (hasSeasonEnded === null) {
    return "Locked";
  }
  if (hasSeasonEnded) {
    return "Locked: the season is over";
  }
  return weekNumber === 1 ? "Locked: Week 1 is over" : "Locked: your next match has started";
}

// When the server locks an open week (#331, #527), as the players say it.
function weekDeadline({ closesAt, closesWith }: WeeklyAddOpenWeek): string {
  if (closesWith === "commissioner") {
    return "Reopened by the commissioner until they close it";
  }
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
