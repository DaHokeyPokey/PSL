import { type MouseEvent, useContext, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { loadSeason } from "../../api/seasons";
import { loadWeeklySubmission, upsertWeeklySubmission, type WeeklySubmission } from "../../api/vault";
import { NavbarTitleContext } from "../../app/AppShell";
import { appNow } from "../../app/sandboxClock";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ImportWizardDialog } from "../vault/ImportWizardDialog";
import { VaultDeckBuilderPage } from "../vault/VaultDeckBuilderPage";
import type { VaultSetSearchItem } from "../vault/vaultDeckBuilderTypes";
import { addImportedRows, WeeklyAddVault, type WeeklyAddDraft } from "./WeeklyAddVault";

export function SeasonVaultDeckBuilderPage() {
  const location = useLocation();
  const { seasonId } = useParams();
  const routeSeasonName = routeSeasonNameFromState(location.state);
  const setNavbarTitle = useContext(NavbarTitleContext);
  const [seasonName, setSeasonName] = useState<string | null>(routeSeasonName);
  const [seasonSets, setSeasonSets] = useState<VaultSetSearchItem[] | null>(null);
  const [weeklySubmission, setWeeklySubmission] = useState<WeeklySubmission | null>(null);
  const [weeklySubmissionError, setWeeklySubmissionError] = useState<string | null>(null);
  const [currentWeekNumber, setCurrentWeekNumber] = useState(1);
  const [isWeeklyAddOpen, setIsWeeklyAddOpen] = useState(false);
  const [isWeeklyImportOpen, setIsWeeklyImportOpen] = useState(false);
  const [weeklyDraftItems, setWeeklyDraftItems] = useState<WeeklyAddDraft>({});
  const [weeklyAddError, setWeeklyAddError] = useState<string | null>(null);

  useEffect(() => {
    if (!seasonId) {
      return;
    }

    let isMounted = true;
    // The page stays mounted across seasons, so the picker must not search the previous season's sets.
    setSeasonSets(null);
    void loadSeason(seasonId)
      .then((season) => {
        if (isMounted) {
          setSeasonName(season.name);
          setCurrentWeekNumber(currentWeekFromStartDate(season.seasonStartDate));
          // Weekly intake accepts the primary set and every additional set.
          setSeasonSets(
            [season.selectedSet, ...season.additionalSelectedSets]
              .filter((set) => set !== null)
              .map((set) => ({ code: set.code.toUpperCase(), id: set.id, name: set.name }))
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
    setWeeklySubmissionError(null);
    setIsWeeklyAddOpen(false);
    setIsWeeklyImportOpen(false);
    void loadWeeklySubmission({ seasonId, weekNumber: currentWeekNumber })
      .then((submission) => {
        if (isMounted) {
          setWeeklySubmission(submission);
          setWeeklyDraftItems(draftItemsFromSubmission(submission));
        }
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
  const canOpenWeeklyAdd = allowance?.eligible === true;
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
  const canAddCards =
    allowance !== null &&
    allowance.allowanceCards > 0 &&
    allowance.remainingCards > 0 &&
    allowance.seasonRemainingCards > 0;
  // Saved picks keep the picker so they can still be changed.
  const showWeeklyAddPicker = canAddCards || (weeklySubmission?.items.length ?? 0) > 0;

  function openWeeklyAdd(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (!canOpenWeeklyAdd) {
      return;
    }
    setWeeklyAddError(null);
    setIsWeeklyAddOpen(true);
  }

  function saveWeeklyAdd() {
    if (!seasonId || overageMessage !== null) {
      return;
    }
    const items = Object.values(weeklyDraftItems).filter((item) => item.quantity > 0);
    setWeeklyAddError(null);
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
        setWeeklySubmission(submission);
        setWeeklyDraftItems(draftItemsFromSubmission(submission));
      })
      .catch(() => {
        setWeeklyAddError("Weekly Add could not be saved.");
      });
  }

  return (
    <>
      <Link className="button is-light psl-season-vault-back-link" state={{ seasonName }} to={`/seasons/${seasonId}`}>
        Back to season page
      </Link>
      <Link
        aria-disabled={!canOpenWeeklyAdd}
        className="button is-light psl-season-vault-weekly-add-button"
        onClick={openWeeklyAdd}
        role="button"
        state={{ seasonName }}
        to={`/seasons/${seasonId}/season-vault-deck-builder`}
      >
        {weeklyAddLabel}
      </Link>
      {weeklySubmissionError ? <p className="help is-danger psl-season-vault-weekly-add-error">{weeklySubmissionError}</p> : null}
      <ConfirmationDialog
        actions={(
          <>
            <button className="button is-light" onClick={() => setIsWeeklyAddOpen(false)} type="button">
              Cancel
            </button>
            <button
              className="button is-light"
              disabled={!showWeeklyAddPicker}
              onClick={() => setIsWeeklyImportOpen(true)}
              type="button"
            >
              Import
            </button>
            <button
              className="button is-primary"
              disabled={!showWeeklyAddPicker || overageMessage !== null}
              onClick={saveWeeklyAdd}
              type="button"
            >
              Save Weekly Add
            </button>
          </>
        )}
        closeAriaLabel="Close Weekly Add"
        headingId="weekly-add-title"
        isOpen={isWeeklyAddOpen}
        onClose={() => setIsWeeklyAddOpen(false)}
        title="Weekly Add"
      >
        {allowance ? (
          <div className="psl-weekly-add-allowance">
            <p>
              Week {allowance.weekNumber}: {allowance.allowanceCards} allowed, {allowance.submittedCards} used,{" "}
              {allowance.remainingCards} left.
            </p>
            <p>
              Season: {allowance.seasonSubmittedCards} used, {allowance.seasonRemainingCards} left.
            </p>
            <p>
              Selected: {draftTotal} card{draftTotal === 1 ? "" : "s"}.
            </p>
          </div>
        ) : null}
        {overageMessage ? <p className="help is-danger">{overageMessage}</p> : null}
        {weeklyAddError ? <p className="help is-danger">{weeklyAddError}</p> : null}
        {showWeeklyAddPicker ? (
          <WeeklyAddVault
            draftItems={weeklyDraftItems}
            onDraftItemsChange={setWeeklyDraftItems}
            seasonSets={seasonSets}
          />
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
      <VaultDeckBuilderPage seasonId={seasonId} workspaceMode="season" />
    </>
  );
}

function draftItemsFromSubmission(submission: WeeklySubmission): WeeklyAddDraft {
  return Object.fromEntries(
    submission.items.map((item) => [
      item.card.id,
      {
        card: { ...item.card, colorIdentity: [], colors: [], finishes: [item.finish], keywords: [], layout: null, power: null, toughness: null },
        finish: item.finish,
        quantity: item.quantity
      }
    ])
  );
}

function currentWeekFromStartDate(seasonStartDate: string | null): number {
  if (!seasonStartDate) {
    return 1;
  }
  const start = new Date(`${seasonStartDate}T00:00:00Z`).getTime();
  if (Number.isNaN(start)) {
    return 1;
  }
  const elapsedDays = Math.floor((appNow() - start) / 86_400_000);
  return Math.max(1, Math.floor(elapsedDays / 7) + 1);
}

function routeSeasonNameFromState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("seasonName" in state)) {
    return null;
  }

  const seasonName = (state as { seasonName?: unknown }).seasonName;
  return typeof seasonName === "string" && seasonName.trim() ? seasonName : null;
}
