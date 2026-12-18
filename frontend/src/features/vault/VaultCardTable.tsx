import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import type { DragEvent, MouseEvent, ReactNode } from "react";

import { formatDate } from "../../app/formatTime";
import { LibraryColumnChooser } from "./LibraryPrimitives";
import { useStoredHiddenColumns } from "./useDeckLibraryView";
import {
  CardImage,
  CardTypeIcon,
  ManaCost,
  SetSymbol,
  VaultCardStepper,
  formatDisplayLabel,
  isUnownedVaultCard,
  rarityClassName,
  vaultCardFaceImageUri,
  vaultCardSelectionLimit
} from "./VaultCardPresentation";
import type { OwnedVaultCard, VaultCardOrder, VaultCardSortKey, VaultCardSummary } from "./vaultDeckBuilderTypes";

type VaultCardColumnId =
  | "art"
  | "name"
  | "manaCost"
  | "manaValue"
  | "type"
  | "set"
  | "released"
  | "rarity"
  | "finish"
  | "quantity"
  | "selected";

interface VaultCardColumn {
  // Always shown, so the column chooser leaves it out.
  fixed?: boolean;
  id: VaultCardColumnId;
  label: string;
  sortKey?: VaultCardSortKey;
}

// The columns between Select and Actions in display order; Select, Card, and Actions always show. Art is the Card
// column's thumbnail (#788), so it has no column of its own.
const VAULT_CARD_COLUMNS: readonly VaultCardColumn[] = [
  { id: "art", label: "Art" },
  { fixed: true, id: "name", label: "Card", sortKey: "name" },
  { id: "manaCost", label: "Cost" },
  { id: "manaValue", label: "Mana value", sortKey: "mana" },
  { id: "type", label: "Type" },
  { id: "set", label: "Set", sortKey: "set" },
  { id: "released", label: "Release date", sortKey: "released" },
  { id: "rarity", label: "Rarity", sortKey: "rarity" },
  // One row per printing and finish (#577); an unowned printing has no row, so no finish.
  { id: "finish", label: "Finish" },
  { id: "quantity", label: "Qty", sortKey: "quantity" },
  { id: "selected", label: "Selected" }
];
const VAULT_CARD_OPTIONAL_COLUMNS = VAULT_CARD_COLUMNS.filter((column) => !column.fixed);
const VAULT_CARD_OPTIONAL_COLUMN_IDS = VAULT_CARD_OPTIONAL_COLUMNS.map((column) => column.id);
// The mockup's nine columns fit a half pane (#788); the chooser keeps these three.
const VAULT_CARD_DEFAULT_HIDDEN_COLUMN_IDS: readonly VaultCardColumnId[] = ["manaValue", "type", "released"];
// One choice for the Vault and Season Pool tables, apart from the Deck Library's.
const VAULT_CARD_COLUMNS_KEY = "psl.vaultCards.columns";
const NUMBER_COLUMNS: ReadonlySet<VaultCardColumnId> = new Set(["manaValue", "quantity"]);

// The table's remembered Columns choice. The Vault pane keeps it, so its chooser sits beside the view toggle (#674).
export function useVaultCardColumns() {
  return useStoredHiddenColumns(VAULT_CARD_COLUMNS_KEY, VAULT_CARD_OPTIONAL_COLUMN_IDS, VAULT_CARD_DEFAULT_HIDDEN_COLUMN_IDS);
}

export type VaultCardColumnChoice = ReturnType<typeof useVaultCardColumns>;

export function VaultCardColumnChooser({ columnChoice: [hiddenColumns, toggleColumn] }: { columnChoice: VaultCardColumnChoice }) {
  return (
    <LibraryColumnChooser columns={VAULT_CARD_OPTIONAL_COLUMNS} hiddenColumns={hiddenColumns} onToggleColumn={toggleColumn} />
  );
}

export interface VaultCardTableProps {
  ariaLabel: string;
  // Kept by the caller, which shows the Columns chooser itself; without it the table shows its own.
  columnChoice?: VaultCardColumnChoice;
  // Owned cards, plus unowned ones (dimmed, quantity 0) when the list shows them.
  cards: readonly OwnedVaultCard[];
  isSelected: (card: OwnedVaultCard) => boolean;
  // Same selected-copy count and step the grid overlay uses; drags move this many copies.
  onAdjustQuantity: (card: OwnedVaultCard, delta: number) => void;
  // Omitted for the Season Pool, which is read-only.
  onDelete?: (card: OwnedVaultCard) => void;
  onDragEnd: (card: OwnedVaultCard) => void;
  onDragStart: (event: DragEvent<HTMLElement>, card: OwnedVaultCard) => void;
  onMouseDown: (event: MouseEvent<HTMLElement>, card: OwnedVaultCard) => void;
  // Header sorts share the list's Order by state.
  onOrderChange: (order: VaultCardOrder) => void;
  onSelect: (card: VaultCardSummary) => void;
  onSelectionChange: (card: OwnedVaultCard, isSelected: boolean) => void;
  order: VaultCardOrder;
  selectedQuantity: (card: OwnedVaultCard) => number;
}

// Keeps a control click from starting the row's pointer drag.
function stopRowPointerDrag(event: MouseEvent<HTMLElement>) {
  event.stopPropagation();
}

// Reuses the Deck Library table styles (#87) so both library tables look the same.
export function VaultCardTable({
  ariaLabel,
  cards,
  columnChoice,
  isSelected,
  onAdjustQuantity,
  onDelete,
  onDragEnd,
  onDragStart,
  onMouseDown,
  onOrderChange,
  onSelect,
  onSelectionChange,
  order,
  selectedQuantity
}: VaultCardTableProps) {
  const ownColumnChoice = useVaultCardColumns();
  const [hiddenColumns] = columnChoice ?? ownColumnChoice;
  const showsArt = !hiddenColumns.includes("art");
  const columns = VAULT_CARD_COLUMNS.filter(
    (column) => column.id !== "art" && (column.fixed || !hiddenColumns.includes(column.id))
  );
  const isAscending = order.endsWith("_asc");

  // Same pattern as the Deck Library headers (#256): a new column sorts ascending, a second click flips it.
  const header = (label: string, sortKey?: VaultCardSortKey, key?: string) => {
    if (!sortKey) {
      return (
        <th key={key} scope="col">
          {label}
        </th>
      );
    }
    const isSorted = order === `${sortKey}_asc` || order === `${sortKey}_desc`;
    const Arrow = isAscending ? ArrowUp : ArrowDown;
    return (
      <th aria-sort={isSorted ? (isAscending ? "ascending" : "descending") : undefined} key={key} scope="col">
        <button
          className="psl-deck-library-table-sort"
          onClick={() => onOrderChange(`${sortKey}_${isSorted && isAscending ? "desc" : "asc"}`)}
          type="button"
        >
          {label}
          {isSorted ? <Arrow aria-hidden="true" size={12} /> : null}
        </button>
      </th>
    );
  };

  const cell = (columnId: VaultCardColumnId, card: OwnedVaultCard, selected: boolean): ReactNode => {
    switch (columnId) {
      case "art": {
        // Front face only; inspect opens the full card, including transform backs.
        const imageUrl = vaultCardFaceImageUri(card, 0);
        return imageUrl ? (
          <CardImage
            alt=""
            className="psl-deck-library-table-art psl-vault-card-table-art"
            draggable={false}
            loading="lazy"
            manaCost={card.manaCost}
            name={card.name}
            src={imageUrl}
          />
        ) : (
          <span
            aria-hidden="true"
            className="psl-deck-library-table-art psl-vault-card-table-art psl-deck-library-table-art-empty"
          />
        );
      }
      case "name":
        return (
          <>
            {showsArt ? cell("art", card, selected) : null}
            <button
              aria-label={`View details for ${card.name}`}
              className="psl-deck-library-table-open"
              onClick={(event) => {
                // Safari does not focus a clicked button; the inspector returns focus to the focused element.
                event.currentTarget.focus();
                onSelect(card);
              }}
              // A long name ends in an ellipsis so the table fits its pane (#788); the title shows all of it.
              title={card.name}
              type="button"
            >
              {card.name}
            </button>
            {card.isIncluded ? <span className="tag is-success psl-included-tag">Included</span> : null}
          </>
        );
      case "manaCost":
        return <ManaCost manaCost={card.manaCost} />;
      case "manaValue":
        return card.manaValue;
      case "type":
        return (
          <>
            <CardTypeIcon typeLine={card.typeLine} />
            {card.typeLine}
          </>
        );
      case "set":
        // "TRK 283" (#788); the set's name is the cell's title.
        return (
          <>
            <SetSymbol card={card} />
            {`${card.setCode.toUpperCase()} ${card.collectorNumber}`}
          </>
        );
      case "released":
        return card.setReleasedAt ? (
          <time dateTime={card.setReleasedAt}>{formatDate(card.setReleasedAt)}</time>
        ) : (
          "—"
        );
      case "rarity":
        // The rarity filter's colored dot, then the name (#788).
        return (
          <>
            <span aria-hidden="true" className={`psl-rarity-swatch psl-rarity-${rarityClassName(card.rarity)}`} />
            {formatDisplayLabel(card.rarity)}
          </>
        );
      case "finish":
        return isUnownedVaultCard(card) ? "—" : formatDisplayLabel(card.finish);
      case "quantity":
        return card.quantity;
      case "selected": {
        if (!selected) {
          return null;
        }
        const copies = selectedQuantity(card);
        // The tiles' − N + stepper (#788); a click on it never starts the row's drag.
        return (
          <div onMouseDown={stopRowPointerDrag}>
            <VaultCardStepper
              canIncrease={copies < vaultCardSelectionLimit(card)}
              cardName={card.name}
              onDecrease={() => onAdjustQuantity(card, -1)}
              onIncrease={() => onAdjustQuantity(card, 1)}
              quantity={copies}
            />
          </div>
        );
      }
    }
  };

  return (
    <>
      {columnChoice ? null : (
        <div className="psl-deck-library-table-toolbar">
          <VaultCardColumnChooser columnChoice={ownColumnChoice} />
        </div>
      )}
      <div className="psl-deck-library-table-scroll psl-vault-card-table-scroll">
        <table aria-label={ariaLabel} className="psl-deck-library-table psl-vault-card-table">
          <thead>
            <tr>
              <th scope="col">
                <span className="is-sr-only">Select</span>
              </th>
              {columns.map((column) => header(column.label, column.sortKey, column.id))}
              {onDelete ? (
                <th scope="col">
                  <span className="is-sr-only">Actions</span>
                </th>
              ) : null}
            </tr>
          </thead>
          <tbody>
            {cards.map((card) => {
              // Unowned printings only open their pop-up: no selection, drag, or delete.
              const isUnowned = isUnownedVaultCard(card);
              const selected = !isUnowned && isSelected(card);

              return (
                // Rows stay drag sources so table mode keeps the grid's source-to-deck action.
                <tr
                  className={`psl-deck-library-table-row psl-vault-card-table-row${
                    isUnowned ? " psl-vault-card-table-row-unowned" : ""
                  }`}
                  draggable={!isUnowned}
                  key={card.ownershipId}
                  onDragEnd={isUnowned ? undefined : () => onDragEnd(card)}
                  onDragStart={isUnowned ? undefined : (event) => onDragStart(event, card)}
                  onMouseDown={isUnowned ? undefined : (event) => onMouseDown(event, card)}
                >
                  <td>
                    {/* The mockup's 14px box on its 24px target (#684, #788), with no label to make the row taller. */}
                    <input
                      aria-label={`Select ${card.name}`}
                      checked={selected}
                      className="psl-checkbox"
                      disabled={isUnowned}
                      onChange={(event) => onSelectionChange(card, event.currentTarget.checked)}
                      type="checkbox"
                    />
                  </td>
                  {columns.map((column) => (
                    <td
                      className={NUMBER_COLUMNS.has(column.id) ? "psl-deck-library-table-number" : undefined}
                      key={column.id}
                      title={column.id === "set" ? card.setName : undefined}
                    >
                      {cell(column.id, card, selected)}
                    </td>
                  ))}
                  {onDelete ? (
                    <td>
                      {isUnowned ? null : (
                        <button
                          aria-label={`Delete ${card.name}`}
                          className="psl-icon-action is-danger"
                          draggable={false}
                          onClick={() => onDelete(card)}
                          onMouseDown={stopRowPointerDrag}
                          type="button"
                        >
                          <Trash2 aria-hidden="true" size={14} />
                        </button>
                      )}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
