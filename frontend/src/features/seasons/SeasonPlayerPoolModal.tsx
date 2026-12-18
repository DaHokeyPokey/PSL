import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useParams, useSearchParams } from "react-router-dom";

import { loadCompleteCardPool } from "../../api/vault";
import { useAnnouncements, ViewerWindowFrame, WindowBlockedNote } from "../../app/viewerWindows";
import { LibraryViewToggle, type LibraryView } from "../vault/LibraryPrimitives";
import {
  cardMatchesVaultFilters,
  filterSetsForQuery,
  groupSetFilterItems,
  orderVaultCards,
  ownedVaultCardFromSeasonCardPoolEntry,
  paginateVaultCards,
  setsForCards,
  SourceResultControls,
  VaultCardFilterBar,
  VaultCardImage,
  vaultPagination
} from "../vault/VaultCardPresentation";
import { VaultCardInspector } from "../vault/VaultCardInspector";
import { VaultCardResultSurface } from "../vault/VaultCardResultSurface";
import { isLandCard, useHideLands } from "../vault/useHideLands";
import { useVaultCardFilters, type VaultCardFilterSnapshot } from "../vault/useVaultCardFilters";
import { useSeasonPlayerName } from "./useSeasonPlayerName";
import {
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_RARITY_OPTIONS,
  type OwnedVaultCard,
  type VaultCardOrder
} from "../vault/vaultDeckBuilderTypes";

const NO_FILTERS: VaultCardFilterSnapshot = { manaColors: [], manaValues: [], query: "", rarities: [], setCodes: [] };

// A read-only mini Vault of another player's season pool (#298). The page unmounts it on close,
// so each opening loads the pool again and starts with no filters on page 1.
export function SeasonPlayerPoolModal({
  inWindow = false,
  onClose,
  ownerUserId,
  playerName,
  seasonId,
  week = null,
  windowBlocked = false
}: {
  // In its own window (#475): the pool alone, without the pop-up around it.
  inWindow?: boolean;
  onClose: () => void;
  ownerUserId: string;
  playerName: string;
  seasonId: string;
  // The opening table's week (a round number): the pool as of that week (#655). Without it, today's.
  week?: number | null;
  // The pop-up stands in for a window the browser blocked.
  windowBlocked?: boolean;
}) {
  const title = poolTitle(playerName, week);
  const filters = useVaultCardFilters();
  const [hideLands, setHideLands] = useHideLands();
  const [submittedFilters, setSubmittedFilters] = useState<VaultCardFilterSnapshot>(NO_FILTERS);
  const [cards, setCards] = useState<OwnedVaultCard[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [view, setView] = useState<LibraryView>("grid");
  const [inspectedCard, setInspectedCard] = useState<OwnedVaultCard | null>(null);
  // Bumped when a save in another page or window changed this season's pool, which then loads again (#475).
  const [reloadKey, setReloadKey] = useState(0);
  const dialogRef = useRef<HTMLElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Same focus contract as VaultCardInspector: focus moves in on open and back to the opener on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeButtonRef.current?.focus();
    return () => opener?.focus();
  }, []);

  // On the document, so Escape still closes after focus falls out of the dialog (a control turning disabled).
  // The card pop-up on top marks its own Escape handled, so that Escape closes only the card pop-up.
  useEffect(() => {
    if (inWindow) {
      return;
    }
    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        onClose();
      }
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [inWindow, onClose]);

  // Announcements name no owner, so any pool of the season loads again.
  useAnnouncements((message) => {
    if (message.type === "season-pool-changed" && message.seasonId === seasonId) {
      setReloadKey((key) => key + 1);
    }
  });

  useEffect(() => {
    let isCurrent = true;
    loadCompleteCardPool(seasonId, ownerUserId, week).then(
      (entries) => {
        if (isCurrent) {
          setCards(entries.map(ownedVaultCardFromSeasonCardPoolEntry));
          // A good load clears an earlier failure (#755).
          setLoadFailed(false);
        }
      },
      () => {
        if (isCurrent) {
          setLoadFailed(true);
        }
      }
    );
    return () => {
      isCurrent = false;
    };
  }, [ownerUserId, reloadKey, seasonId, week]);

  const poolCards = cards ?? [];
  // The included basic land copies are not part of the pool's count (#333).
  const copyCount = poolCards.reduce((total, card) => total + (card.isIncluded ? 0 : card.quantity), 0);
  const sortedCards = orderVaultCards(
    poolCards.filter(
      (card) => cardMatchesVaultFilters(card, submittedFilters) && !(hideLands && isLandCard(card.typeLine))
    ),
    filters.order
  );
  const pagination = vaultPagination(sortedCards.length, filters.pageSize, filters.page);
  const pageCards = paginateVaultCards(sortedCards, pagination);
  const submittedIsFiltered = Object.values(submittedFilters).some((value) => value.length > 0);
  // A failed reload keeps the cards it had and says so (#755).
  const reloadFailed = loadFailed && cards !== null;
  const fallbackMessage = loadFailed && cards === null
    ? "We could not load this card pool."
    : cards === null
      ? "Loading card pool."
      : cards.length === 0
        ? "No cards in this pool yet."
        : "No cards match this search.";

  // A click anywhere on a card's tile or row, or Enter on its button. The button takes focus first:
  // Safari does not focus a clicked button, and the card pop-up returns focus to the focused element.
  function inspectCard(event: MouseEvent<HTMLElement>, card: OwnedVaultCard) {
    event.currentTarget.querySelector("button")?.focus();
    setInspectedCard(card);
  }

  function trapTab(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Tab") {
      return;
    }

    const focusable = Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>("button:not(:disabled), input, select") ?? []
    );
    const first = focusable[0];
    const last = focusable.at(-1);
    // The dialog itself takes focus on a click inside it, and its backdrop button comes before it.
    const atStart = document.activeElement === first || document.activeElement === dialogRef.current;
    if (event.shiftKey && atStart) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  const copyCountLine = cards ? (
    <p className="psl-card-modal-set-line">{`${copyCount} card${copyCount === 1 ? "" : "s"}`}</p>
  ) : null;
  // Beside the pool, not in it, so each keeps its own Tab trap. No usage: the signed-in player's copies,
  // decks and record do not belong next to another player's pool.
  const cardPopUp = inspectedCard ? (
    <VaultCardInspector card={inspectedCard} onClose={() => setInspectedCard(null)} />
  ) : null;
  const body = (
    <section className="modal-card-body psl-season-player-pool-body">
      {windowBlocked ? <WindowBlockedNote /> : null}
      {reloadFailed ? (
        <p className="notification is-warning is-light" role="alert">
          We could not reload this card pool, so it may be out of date.
        </p>
      ) : null}
      <div className="psl-vault-search-panel psl-source-search-panel">
        <VaultCardFilterBar
          expandedSetGroups={filters.expandedSetGroups}
          filterState={filters.openFilter}
          hideLandsToggle={{
            checked: hideLands,
            onChange: (next) => {
              setHideLands(next);
              filters.setPage(1);
            }
          }}
          manaOptions={VAULT_MANA_FILTERS}
          manaValueOptions={VAULT_MANA_VALUE_OPTIONS}
          onClearManaColors={filters.clearManaColors}
          onClearManaValues={filters.clearManaValues}
          onClearRarities={filters.clearRarities}
          onClearSetCodes={filters.clearSetCodes}
          onCloseFilter={filters.closeFilter}
          onSearchQueryChange={filters.setQuery}
          onSetFilterQueryChange={filters.setSetFilterQuery}
          onToggleExpandedSetGroup={filters.toggleExpandedSetGroup}
          onToggleFilter={filters.toggleFilter}
          onToggleManaColor={filters.toggleManaColor}
          onToggleManaValue={filters.toggleManaValue}
          onToggleRarity={filters.toggleRarity}
          onToggleSetCode={filters.toggleSetCode}
          onToggleSetGroup={filters.toggleSetGroup}
          rarityOptions={VAULT_RARITY_OPTIONS}
          resetAction={{
            disabled: !filters.filtersAreActive() && !submittedIsFiltered,
            label: "Reset",
            onClick: () => {
              filters.resetFilters();
              setSubmittedFilters(NO_FILTERS);
            }
          }}
          resultControls={
            <SourceResultControls
              currentPage={pagination.currentPage}
              onOrderChange={(event) => {
                filters.setOrder(event.target.value as VaultCardOrder);
                filters.setPage(1);
              }}
              onPageChange={filters.setPage}
              onPageSizeChange={(event) => {
                filters.setPageSize(Number(event.target.value));
                filters.setPage(1);
              }}
              order={filters.order}
              pageNavLabel="Card pool pages"
              pageSelectAriaLabel="Card pool page"
              pageSize={filters.pageSize}
              rangeText={hideLands ? `${pagination.rangeText} (lands hidden)` : pagination.rangeText}
              totalPages={pagination.totalPages}
            />
          }
          searchAction={{
            disabled: false,
            label: "Search",
            onClick: () => {
              setSubmittedFilters(filters.snapshot);
              filters.setPage(1);
              filters.setOpenFilter(null);
            }
          }}
          searchAriaLabel="Card search"
          searchInputId="season-player-pool-card-search"
          searchPlaceholder="Search card pool"
          searchQuery={filters.query}
          selectedManaColors={filters.manaColors}
          selectedManaValues={filters.manaValues}
          selectedRarities={filters.rarities}
          selectedSetCodes={filters.selectedSetCodes}
          setFilterItems={groupSetFilterItems(filterSetsForQuery(setsForCards(poolCards), filters.setFilterQuery))}
          setFilterQuery={filters.setFilterQuery}
        />
      </div>

      <LibraryViewToggle ariaLabel="Card pool view" onChange={setView} value={view} />

      <VaultCardResultSurface
        className="psl-vault-card-scroll-area psl-vault-card-density-small"
        fallback={<p className="psl-vault-empty-state">{fallbackMessage}</p>}
        hasResults={pageCards.length > 0}
        items={pageCards}
        renderItem={(card) => (
          <article
            aria-label={card.name}
            className="psl-vault-search-card-tile"
            key={card.ownershipId}
            onClick={(event) => inspectCard(event, card)}
          >
            <div className="psl-vault-search-card-frame">
              <button
                aria-label={`View details for ${card.name}`}
                className="psl-vault-search-card-button"
                type="button"
              >
                <VaultCardImage card={card} className="psl-vault-search-card-image" />
              </button>
              <span className="psl-deck-card-stack-count">×{card.quantity}</span>
              {card.isIncluded ? <span className="tag is-success psl-included-tag">Included</span> : null}
            </div>
            <span className="psl-season-player-pool-finish">{card.finishes[0]}</span>
          </article>
        )}
        renderResults={
          view === "table"
            ? (tableCards) => (
                <div className="psl-deck-library-table-scroll">
                  <table aria-label={`${playerName}'s cards`} className="psl-deck-library-table psl-vault-card-table">
                    <thead>
                      <tr>
                        {["Name", "Mana value", "Type", "Set", "Rarity", "Finish", "Quantity"].map((header) => (
                          <th key={header} scope="col">
                            {header}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tableCards.map((card) => (
                        <tr
                          className="psl-deck-library-table-row"
                          key={card.ownershipId}
                          onClick={(event) => inspectCard(event, card)}
                        >
                          <td>
                            <button
                              aria-label={`View details for ${card.name}`}
                              className="psl-deck-library-table-open"
                              type="button"
                            >
                              {card.name}
                            </button>
                            {card.isIncluded ? (
                              <span className="tag is-success psl-included-tag">Included</span>
                            ) : null}
                          </td>
                          <td className="psl-deck-library-table-number">{card.manaValue}</td>
                          <td>{card.typeLine}</td>
                          <td title={card.setCode}>{card.setName}</td>
                          <td>{card.rarity}</td>
                          <td>{card.finishes[0]}</td>
                          <td className="psl-deck-library-table-number">{card.quantity}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            : undefined
        }
      />
    </section>
  );

  if (inWindow) {
    return (
      <div className="psl-viewer-window-panel">
        {copyCountLine}
        {body}
        {cardPopUp}
      </div>
    );
  }

  return (
    <div className="modal is-active">
      <button
        aria-label={`Close ${title}`}
        className="modal-background psl-modal-background-button"
        onClick={onClose}
        type="button"
      />
      <section
        aria-label={title}
        aria-modal="true"
        className="modal-card psl-season-player-pool-modal"
        onKeyDown={trapTab}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        <header className="modal-card-head psl-card-modal-head">
          <div className="psl-card-modal-title-row">
            <h2 className="modal-card-title">{title}</h2>
            {copyCountLine}
          </div>
          <button
            aria-label="Close"
            className="delete psl-card-modal-close"
            onClick={onClose}
            ref={closeButtonRef}
            type="button"
          />
        </header>
        {body}
      </section>
      {cardPopUp}
    </div>
  );
}

function poolTitle(playerName: string, week: number | null): string {
  return week === null ? `${playerName}'s card pool` : `${playerName}'s card pool, Week ${week}`;
}

// Another player's card pool in its own window (#475), as the pool pop-up shows it.
export function SeasonPlayerPoolWindow() {
  const { seasonId, userId } = useParams();
  const [searchParams] = useSearchParams();
  // ?week=N from the opening table (#655); anything but a week the API takes (1 to 1000) shows
  // today's pool.
  const weekParam = searchParams.get("week") ?? "";
  const weekNumber = /^[1-9]\d*$/.test(weekParam) ? Number(weekParam) : null;
  const week = weekNumber !== null && weekNumber <= 1000 ? weekNumber : null;
  // The League Table names the pool's owner; the opener's ?player= name (#755) is only the first paint, and the name
  // for an owner the table doesn't list, since an address can name anyone (#797).
  const openerName = searchParams.get("player")?.trim() || null;
  const standingsName = useSeasonPlayerName(seasonId, userId);
  const playerName = standingsName || openerName;
  const title = playerName ? poolTitle(playerName, week) : "Card pool";

  return (
    <ViewerWindowFrame title={title}>
      {seasonId && userId ? (
        <SeasonPlayerPoolModal
          inWindow
          onClose={() => window.close()}
          ownerUserId={userId}
          playerName={playerName ?? "Player"}
          seasonId={seasonId}
          week={week}
        />
      ) : null}
    </ViewerWindowFrame>
  );
}
