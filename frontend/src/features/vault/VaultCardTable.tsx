import { Minus, Plus, Trash2 } from "lucide-react";
import type { DragEvent, MouseEvent } from "react";

import { CardTypeIcon, ManaCost, SetSymbol, vaultCardFaceImageUri } from "./VaultCardPresentation";
import type { OwnedVaultCard, VaultCardSummary } from "./vaultDeckBuilderTypes";

export interface VaultCardTableProps {
  ariaLabel: string;
  cards: readonly OwnedVaultCard[];
  isSelected: (card: OwnedVaultCard) => boolean;
  // Same selected-copy count and step the grid overlay uses; drags move this many copies.
  onAdjustQuantity: (card: OwnedVaultCard, delta: number) => void;
  // Omitted for the Season Pool, which is read-only.
  onDelete?: (card: OwnedVaultCard) => void;
  onDragEnd: (card: OwnedVaultCard) => void;
  onDragStart: (event: DragEvent<HTMLElement>, card: OwnedVaultCard) => void;
  onMouseDown: (event: MouseEvent<HTMLElement>, card: OwnedVaultCard) => void;
  onSelect: (card: VaultCardSummary) => void;
  onSelectionChange: (card: OwnedVaultCard, isSelected: boolean) => void;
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
  isSelected,
  onAdjustQuantity,
  onDelete,
  onDragEnd,
  onDragStart,
  onMouseDown,
  onSelect,
  onSelectionChange,
  selectedQuantity
}: VaultCardTableProps) {
  return (
    <div className="psl-deck-library-table-scroll">
      <table aria-label={ariaLabel} className="psl-deck-library-table psl-vault-card-table">
        <thead>
          <tr>
            <th scope="col">
              <span className="is-sr-only">Select</span>
            </th>
            <th scope="col">Art</th>
            <th scope="col">Name</th>
            <th scope="col">Mana cost</th>
            <th scope="col">Mana value</th>
            <th scope="col">Type</th>
            <th scope="col">Set</th>
            <th scope="col">Rarity</th>
            <th scope="col">Quantity</th>
            <th scope="col">Selected</th>
            {onDelete ? <th scope="col">Actions</th> : null}
          </tr>
        </thead>
        <tbody>
          {cards.map((card) => {
            // Front face only; inspect opens the full card, including transform backs.
            const imageUrl = vaultCardFaceImageUri(card, 0);
            const selected = isSelected(card);
            const copies = selected ? selectedQuantity(card) : 0;

            return (
              // Rows stay drag sources so table mode keeps the grid's source-to-deck action.
              <tr
                className="psl-deck-library-table-row psl-vault-card-table-row"
                draggable
                key={card.ownershipId}
                onDragEnd={() => onDragEnd(card)}
                onDragStart={(event) => onDragStart(event, card)}
                onMouseDown={(event) => onMouseDown(event, card)}
              >
                <td>
                  <input
                    aria-label={`Select ${card.name}`}
                    checked={selected}
                    onChange={(event) => onSelectionChange(card, event.currentTarget.checked)}
                    type="checkbox"
                  />
                </td>
                <td>
                  {imageUrl ? (
                    <img
                      alt=""
                      className="psl-deck-library-table-art psl-vault-card-table-art"
                      draggable={false}
                      loading="lazy"
                      src={imageUrl}
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      className="psl-deck-library-table-art psl-vault-card-table-art psl-deck-library-table-art-empty"
                    />
                  )}
                </td>
                <td>
                  <button
                    aria-label={`View details for ${card.name}`}
                    className="psl-deck-library-table-open"
                    onClick={(event) => {
                      // Safari does not focus a clicked button; the inspector returns focus to the focused element.
                      event.currentTarget.focus();
                      onSelect(card);
                    }}
                    type="button"
                  >
                    {card.name}
                  </button>
                </td>
                <td>
                  <ManaCost manaCost={card.manaCost} />
                </td>
                <td className="psl-deck-library-table-number">{card.manaValue}</td>
                <td>
                  <CardTypeIcon typeLine={card.typeLine} />
                  {card.typeLine}
                </td>
                <td title={card.setCode}>
                  <SetSymbol card={card} />
                  {card.setName}
                </td>
                <td>{card.rarity}</td>
                <td className="psl-deck-library-table-number">{card.quantity}</td>
                <td>
                  {selected ? (
                    <div className="psl-deck-library-table-actions">
                      <button
                        aria-label={`Remove one ${card.name}`}
                        className="button psl-vault-toolbar-button psl-deck-home-action-button"
                        draggable={false}
                        onClick={() => onAdjustQuantity(card, -1)}
                        onMouseDown={stopRowPointerDrag}
                        type="button"
                      >
                        <Minus aria-hidden="true" size={14} />
                      </button>
                      <span
                        aria-label={`${copies} selected ${card.name} card${copies === 1 ? "" : "s"}`}
                        className="psl-deck-card-stack-count"
                      >
                        x{copies}
                      </span>
                      <button
                        aria-label={`Add one ${card.name}`}
                        className="button psl-vault-toolbar-button psl-deck-home-action-button"
                        disabled={copies >= card.quantity}
                        draggable={false}
                        onClick={() => onAdjustQuantity(card, 1)}
                        onMouseDown={stopRowPointerDrag}
                        type="button"
                      >
                        <Plus aria-hidden="true" size={14} />
                      </button>
                    </div>
                  ) : null}
                </td>
                {onDelete ? (
                  <td>
                    <button
                      aria-label={`Delete ${card.name}`}
                      className="button psl-vault-toolbar-button psl-deck-home-action-button"
                      draggable={false}
                      onClick={() => onDelete(card)}
                      onMouseDown={stopRowPointerDrag}
                      type="button"
                    >
                      <Trash2 aria-hidden="true" size={14} />
                      <span>Delete</span>
                    </button>
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
