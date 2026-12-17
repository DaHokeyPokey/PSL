import { AlertTriangle, GripVertical, Trash2 } from "lucide-react";
import { useId, type DragEvent, type MouseEvent } from "react";

import { groupDeckCards } from "./deckCardGrouping";
import { ManaCost } from "./VaultCardPresentation";
import type { DeckCardStack, VaultCardSummary } from "./vaultDeckBuilderTypes";

interface ActiveDeckListProps {
  isSelected: (stack: DeckCardStack) => boolean;
  onDelete: (stack: DeckCardStack) => void;
  onDragEnd: (stack: DeckCardStack) => void;
  onDragStart: (event: DragEvent<HTMLElement>, stack: DeckCardStack) => void;
  onMouseDown: (event: MouseEvent<HTMLElement>, stack: DeckCardStack) => void;
  onSelect: (card: VaultCardSummary) => void;
  onSelectionChange: (stack: DeckCardStack, isSelected: boolean) => void;
  // A Collection's list (#283): no drag handle, selection or delete, since its cards come from the Vault.
  readOnly?: boolean;
  // How many of a selected stack's copies a drag out moves, as the grid tile's stepper picked them (AID-669).
  selectedQuantity: (stack: DeckCardStack) => number;
  stacks: readonly DeckCardStack[];
}

// The mockup's ⚠ mark (#788). Visible text still tells the two warnings apart without hover; the hidden suffix
// completes the spoken name.
function DeckListWarning({ label }: { label: string }) {
  return (
    <span className="psl-active-deck-list-warning" title={`${label} warning`}>
      <AlertTriangle aria-hidden="true" size={14} />
      <span>{label}</span>
      <span className="is-sr-only"> warning</span>
    </span>
  );
}

export function ActiveDeckList({
  isSelected,
  onDelete,
  onDragEnd,
  onDragStart,
  onMouseDown,
  onSelect,
  onSelectionChange,
  readOnly = false,
  selectedQuantity,
  stacks
}: ActiveDeckListProps) {
  const headingIdPrefix = useId();

  return (
    <section aria-label="Deck list" className="psl-active-deck-list">
      <div className="psl-active-deck-list-columns">
        {groupDeckCards(stacks).map((group) => (
          <section
            aria-labelledby={`${headingIdPrefix}-${group.name}`}
            className="psl-active-deck-list-group"
            key={group.name}
          >
            {/* "Creatures · 15" (#788); the group keeps its name alone. */}
            <h3 className="psl-active-deck-list-heading">
              <span id={`${headingIdPrefix}-${group.name}`}>{group.name}</span>
              <span className="psl-active-deck-list-count">
                {" · "}
                {group.items.reduce((total, item) => total + item.quantity, 0)}
              </span>
            </h3>
            {/* Safari drops list semantics from an unstyled list unless the role is explicit. */}
            <ul className="psl-active-deck-list-rows" role="list">
              {group.items.map((stack) => {
                const { card } = stack;
                const selectedCopies = !readOnly && isSelected(stack) ? selectedQuantity(stack) : 0;
                return (
                  <li
                    className={`psl-active-deck-list-row${selectedCopies > 0 ? " is-selected" : ""}`}
                    key={stack.stackKey}
                  >
                    {readOnly ? null : (
                      <>
                        {/* Only the handle drags, so clicks on the row's controls never start a drag. */}
                        <span
                          aria-hidden="true"
                          className="psl-active-deck-list-drag-handle"
                          draggable
                          onDragEnd={() => onDragEnd(stack)}
                          onDragStart={(event) => onDragStart(event, stack)}
                          onMouseDown={(event) => onMouseDown(event, stack)}
                          title={`Drag ${card.name}`}
                        >
                          <GripVertical size={14} />
                        </span>
                        {/* The label is the box's 36px target (#684). */}
                        <label className="psl-row-checkbox">
                          <input
                            aria-label={`Select ${card.name}`}
                            checked={isSelected(stack)}
                            className="psl-checkbox"
                            onChange={(event) => onSelectionChange(stack, event.currentTarget.checked)}
                            type="checkbox"
                          />
                        </label>
                      </>
                    )}
                    <span className="psl-active-deck-list-quantity">{stack.quantity}</span>
                    <button
                      aria-label={`View details for ${card.name}`}
                      className="psl-active-deck-list-name"
                      onClick={(event) => {
                        // Safari does not focus a clicked button; the inspector returns focus to the focused element.
                        event.currentTarget.focus();
                        onSelect(card);
                      }}
                      type="button"
                    >
                      {card.name}
                    </button>
                    {stack.hasCopyLimitWarning ? <DeckListWarning label="Copy limit" /> : null}
                    {stack.hasOwnershipWarning ? <DeckListWarning label="Ownership" /> : null}
                    <ManaCost manaCost={card.manaCost} />
                    {selectedCopies > 0 ? (
                      <span aria-label={`${selectedCopies} selected ${card.name} card${selectedCopies === 1 ? "" : "s"}`}>
                        {selectedCopies} selected
                      </span>
                    ) : null}
                    {readOnly ? null : (
                      <button
                        aria-label={`Delete ${card.name}`}
                        className="psl-icon-action is-danger"
                        onClick={() => onDelete(stack)}
                        type="button"
                      >
                        <Trash2 aria-hidden="true" size={14} />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}
