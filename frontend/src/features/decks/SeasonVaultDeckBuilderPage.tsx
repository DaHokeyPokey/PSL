import type { FormEvent, MouseEvent } from "react";
import { useContext, useEffect, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";

import { searchSelectedSetCards } from "../../api/cards";
import type { CardSearchItem } from "../../api/cards";
import { loadSeason } from "../../api/seasons";
import { loadWeeklySubmission, upsertWeeklySubmission } from "../../api/vault";
import type { CardFinish, WeeklySubmission } from "../../api/vault";
import { NavbarTitleContext } from "../../app/AppShell";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { VaultDeckBuilderPage } from "../vault/VaultDeckBuilderPage";

type WeeklyAddDraftItem = {
  card: CardSearchItem;
  finish: CardFinish;
  quantity: number;
};

export function SeasonVaultDeckBuilderPage() {
  const location = useLocation();
  const { seasonId } = useParams();
  const routeSeasonName = routeSeasonNameFromState(location.state);
  const setNavbarTitle = useContext(NavbarTitleContext);
  const [seasonName, setSeasonName] = useState<string | null>(routeSeasonName);
  const [weeklySubmission, setWeeklySubmission] = useState<WeeklySubmission | null>(null);
  const [weeklySubmissionError, setWeeklySubmissionError] = useState<string | null>(null);
  const [currentWeekNumber, setCurrentWeekNumber] = useState(1);
  const [isWeeklyAddOpen, setIsWeeklyAddOpen] = useState(false);
  const [weeklySearchQuery, setWeeklySearchQuery] = useState("");
  const [weeklySearchResults, setWeeklySearchResults] = useState<CardSearchItem[]>([]);
  const [weeklyDraftItems, setWeeklyDraftItems] = useState<Record<string, WeeklyAddDraftItem>>({});
  const [weeklyAddError, setWeeklyAddError] = useState<string | null>(null);

  useEffect(() => {
    if (!seasonId) {
      return;
    }

    let isMounted = true;
    void loadSeason(seasonId)
      .then((season) => {
        if (isMounted) {
          setSeasonName(season.name);
          setCurrentWeekNumber(currentWeekFromStartDate(season.seasonStartDate));
        }
      })
      .catch(() => {
        if (isMounted) {
          setSeasonName(null);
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
    setWeeklySearchQuery("");
    setWeeklySearchResults([]);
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

  useEffect(() => {
    if (!isWeeklyAddOpen || !seasonId) {
      return;
    }

    let isMounted = true;
    void searchSelectedSetCards({ seasonId, query: weeklySearchQuery })
      .then((results) => {
        if (isMounted) {
          setWeeklySearchResults(results.items);
        }
      })
      .catch(() => {
        if (isMounted) {
          setWeeklyAddError("Card search is unavailable.");
        }
      });

    return () => {
      isMounted = false;
    };
  }, [isWeeklyAddOpen, seasonId]);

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

  function openWeeklyAdd(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    if (!canOpenWeeklyAdd) {
      return;
    }
    setWeeklyAddError(null);
    setIsWeeklyAddOpen(true);
  }

  function searchWeeklyCards(event: FormEvent) {
    event.preventDefault();
    if (!seasonId) {
      return;
    }
    setWeeklyAddError(null);
    void searchSelectedSetCards({ seasonId, query: weeklySearchQuery }).then((results) => {
      setWeeklySearchResults(results.items);
    }).catch(() => {
      setWeeklyAddError("Card search is unavailable.");
    });
  }

  function addWeeklyCard(card: CardSearchItem) {
    const finish = preferredFinish(card.finishes);
    setWeeklyDraftItems((current) => ({
      ...current,
      [card.id]: {
        card,
        finish,
        quantity: current[card.id]?.quantity ?? 1
      }
    }));
  }

  function updateWeeklyQuantity(cardId: string, quantity: number) {
    setWeeklyDraftItems((current) => {
      const item = current[cardId];
      if (!item) {
        return current;
      }
      return {
        ...current,
        [cardId]: { ...item, quantity }
      };
    });
  }

  function saveWeeklyAdd() {
    if (!seasonId) {
      return;
    }
    const items = Object.values(weeklyDraftItems).filter((item) => item.quantity > 0);
    const total = items.reduce((sum, item) => sum + item.quantity, 0);
    const maxCards = weeklySubmission?.allowance.allowanceCards ?? 0;
    if (maxCards > 0 && total > maxCards) {
      setWeeklyAddError(`Weekly Add cannot exceed ${maxCards} cards.`);
      return;
    }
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
            <button className="button is-primary" onClick={saveWeeklyAdd} type="button">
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
        <form className="field has-addons" onSubmit={searchWeeklyCards}>
          <label className="label is-sr-only" htmlFor="weekly-add-card-search">Card</label>
          <div className="control is-expanded">
            <input
              className="input"
              id="weekly-add-card-search"
              onChange={(event) => setWeeklySearchQuery(event.target.value)}
              type="search"
              value={weeklySearchQuery}
            />
          </div>
          <div className="control">
            <button className="button is-light" type="submit">Search</button>
          </div>
        </form>
        {weeklyAddError ? <p className="help is-danger">{weeklyAddError}</p> : null}
        <div className="psl-weekly-add-results">
          {weeklySearchResults.map((card) => (
            <button className="button is-light" key={card.id} onClick={() => addWeeklyCard(card)} type="button">
              Add {card.name}
            </button>
          ))}
        </div>
        <div className="psl-weekly-add-selected">
          {Object.values(weeklyDraftItems).map((item) => (
            <label className="field" key={item.card.id}>
              <span className="label">{item.card.name} quantity</span>
              <input
                className="input"
                min="0"
                onChange={(event) => updateWeeklyQuantity(item.card.id, Number(event.target.value))}
                type="number"
                value={item.quantity}
              />
            </label>
          ))}
        </div>
      </ConfirmationDialog>
      <VaultDeckBuilderPage seasonId={seasonId} workspaceMode="season" />
    </>
  );
}

function draftItemsFromSubmission(submission: WeeklySubmission): Record<string, WeeklyAddDraftItem> {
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

function preferredFinish(finishes: string[]): CardFinish {
  if (finishes.includes("nonfoil")) {
    return "nonfoil";
  }
  if (finishes.includes("foil")) {
    return "foil";
  }
  return "etched";
}

function currentWeekFromStartDate(seasonStartDate: string | null): number {
  if (!seasonStartDate) {
    return 1;
  }
  const start = new Date(`${seasonStartDate}T00:00:00Z`).getTime();
  if (Number.isNaN(start)) {
    return 1;
  }
  const elapsedDays = Math.floor((Date.now() - start) / 86_400_000);
  return Math.max(1, Math.floor(elapsedDays / 7) + 1);
}

function routeSeasonNameFromState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("seasonName" in state)) {
    return null;
  }

  const seasonName = (state as { seasonName?: unknown }).seasonName;
  return typeof seasonName === "string" && seasonName.trim() ? seasonName : null;
}
