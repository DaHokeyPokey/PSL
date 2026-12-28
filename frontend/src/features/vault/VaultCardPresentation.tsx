import {
  Archive,
  ChevronDown,
  ChevronRight,
  Minus,
  Plus,
  RefreshCcw,
  RotateCcw,
  Search,
  Trash2,
  WalletCards,
  X
} from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type ImgHTMLAttributes,
  type MouseEvent,
  type ReactNode
} from "react";
import { flushSync } from "react-dom";

import {
  searchCards,
  searchSets,
  type CardSearchItem,
  type SetSearchItem
} from "../../api/cards";
import { ApiClientError } from "../../api/client";
import { countLabel, formatCount } from "../../app/formatCount";
import {
  type DeckCardSummary,
  type ProfileDeckCollection,
  type ProfileDeckDetail,
  type ProfileDeckSummary,
  type SeasonDeckDetail,
  type SeasonDeckSummary
} from "../../api/decks";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { FallbackImage } from "../../components/FallbackImage";
import { MagicSymbol } from "../../components/MagicSymbol";
import {
  VAULT_CARD_ORDER_OPTIONS,
  VAULT_FILTER_DROPDOWN_CLOSE_DELAY_MS,
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_PAGE_SIZE_OPTIONS,
  VAULT_RARITY_OPTIONS,
  VAULT_RARITY_ORDER,
  VAULT_SET_FILTER_PAGE_SIZE,
  type DeckCard,
  type DeckCardStack,
  type OwnedVaultCard,
  type VaultCardFilters,
  type VaultCardOrder,
  type VaultFilterName,
  type VaultCardSummary,
  type VaultDeck,
  type VaultSearchResults,
  type VaultFilterFacet,
  type VaultModuleOption,
  type VaultPaneModuleId,
  type VaultSetFilterItem,
  type VaultSetSearchItem
} from "./vaultDeckBuilderTypes";
import {
  profileDeckDraftFromDetail,
  seasonDeckDraftFromDetail,
  type DeckDraftCard
} from "../decks/deckDrafts";
import { cloneDeckCards, preferredFinish } from "./vaultDeckBuilderState";
import type { CardFinish, CardPoolEntry } from "../../api/vault";
import type { ProfileVaultEntry } from "../../api/profile";


export function VaultConfirmationDialog({
  children,
  closeAriaLabel,
  confirmLabel,
  headingId,
  isOpen,
  onCancel,
  onConfirm,
  title
}: {
  children: ReactNode;
  closeAriaLabel: string;
  confirmLabel: string;
  headingId: string;
  isOpen: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  title: string;
}) {
  if (!isOpen) {
    return null;
  }

  return (
    <ConfirmationDialog
      actions={
        <>
          <button
            className="button psl-vault-action-button"
            onClick={onCancel}
            type="button"
          >
            Cancel
          </button>
          <button
            className="button psl-vault-action-button"
            onClick={onConfirm}
            type="button"
          >
            <Trash2 aria-hidden="true" size={15} />
            <span>{confirmLabel}</span>
          </button>
        </>
      }
      closeAriaLabel={closeAriaLabel}
      headingId={headingId}
      isOpen={isOpen}
      onClose={onCancel}
      title={title}
    >
      {children}
    </ConfirmationDialog>
  );
}

export function VaultSearchCardTile({
  card,
  finishLabel,
  isSelected,
  isDraggable = false,
  isIncluded = false,
  isUnowned = false,
  onAdd,
  onDecreaseQuantity,
  onDragEnd,
  onDragStart,
  onDelete,
  onIncreaseQuantity,
  onMouseDown,
  onMouseUp,
  onSelectionChange,
  selectionMode,
  onSelect,
  selectedQuantity,
  showActions = false,
  stackCount
}: {
  card: VaultCardSummary;
  // An owned card's finish, under the card (#577), as the Season page pool pop-up shows it.
  finishLabel?: string;
  isSelected: boolean;
  isDraggable?: boolean;
  // A Season Pool's included basic land copy, tagged Included.
  isIncluded?: boolean;
  // A printing the player does not own: dimmed at quantity 0 and never selected.
  isUnowned?: boolean;
  // With showActions: an unselected card has Add under it in place of its rarity and number, as in the Weekly Add (#702).
  onAdd?: () => void;
  onDecreaseQuantity?: () => void;
  onDragEnd?: () => void;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDelete?: () => void;
  onIncreaseQuantity?: () => void;
  onMouseDown?: (event: MouseEvent<HTMLElement>) => void;
  onMouseUp?: () => void;
  // Left out where cards can't be selected, such as a Collection's (#283): the tile then has no checkbox.
  onSelectionChange?: (isSelected: boolean) => void;
  onSelect: (card: VaultCardSummary) => void;
  selectedQuantity?: number;
  selectionMode: boolean;
  // The Vault / Deck Builder panes (#674): the checkbox shows on hover (#797), and a selected card has its - N +
  // stepper under it and ×N off its corner. Other windows keep the hover overlay.
  showActions?: boolean;
  stackCount?: number;
}) {
  const tileRef = useRef<HTMLElement>(null);
  const [isActionOverlayVisible, setIsActionOverlayVisible] = useState(false);
  const showsStepper = showActions && isSelected && typeof selectedQuantity === "number" && selectedQuantity > 0;
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const previewImageUrl = vaultCardFaceImageUri(card, 0);
  const canFlip = vaultCardFaceImageUri(card, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;

  useEffect(() => {
    if (!previewImageUrl) {
      return;
    }

    const image = new Image();
    image.src = previewImageUrl;
  }, [previewImageUrl]);

  const tileClassName = [
    "psl-vault-search-card-tile",
    canFlip ? "psl-vault-search-card-tile-flippable" : null,
    isDraggable ? "psl-vault-search-card-tile-draggable" : null,
    // A tile with a checkbox (and so a hover delete button) insets a failed picture's framed name below them (#683).
    onSelectionChange ? "psl-vault-search-card-tile-selectable" : null,
    selectionMode ? "psl-vault-search-card-tile-selection-mode" : null,
    showActions ? "psl-vault-search-card-tile-actions-visible" : null,
    isSelected ? "psl-vault-search-card-tile-selected" : null,
    isUnowned ? "psl-vault-card-unowned" : null
  ]
    .filter(Boolean)
    .join(" ");

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  // Add and the stepper take each other's place, so the focus of the one that goes moves to the other's add button.
  function changeCopies(change: (() => void) | undefined) {
    const hadFocus = tileRef.current?.contains(document.activeElement);
    flushSync(() => change?.());
    if (hadFocus && !tileRef.current?.contains(document.activeElement)) {
      tileRef.current?.querySelector<HTMLElement>(".psl-vault-card-add, .psl-vault-card-stepper > :last-child")?.focus();
    }
  }

  return (
    <article
      aria-label={card.name}
      className={tileClassName}
      draggable={isDraggable || undefined}
      onDragEnd={onDragEnd}
      onDragStart={onDragStart}
      onMouseEnter={() => setIsActionOverlayVisible(true)}
      onMouseLeave={() => setIsActionOverlayVisible(false)}
      onMouseDown={onMouseDown}
      onMouseUp={onMouseUp}
      ref={tileRef}
    >
      <div className="psl-vault-search-card-frame">
        {onSelectionChange ? (
          <label className="psl-vault-card-selection-hotspot">
            <input
              aria-label={`Select ${card.name}`}
              checked={isSelected}
              className="psl-vault-card-select-checkbox psl-checkbox"
              disabled={isUnowned}
              onChange={(event) => onSelectionChange(event.currentTarget.checked)}
              type="checkbox"
            />
          </label>
        ) : null}
        <button
          aria-label={`View details for ${card.name}`}
          className="psl-vault-search-card-button"
          draggable={isDraggable || undefined}
          onDragEnd={onDragEnd}
          onDragStart={onDragStart}
          onMouseDown={onMouseDown}
          onMouseUp={onMouseUp}
          onClick={(event) => {
            // Safari does not focus a clicked button; the inspector returns focus to the focused element.
            event.currentTarget.focus();
            onSelect(card);
          }}
          type="button"
        >
          <VaultCardImage card={card} className="psl-vault-search-card-image" faceIndex={shownFaceIndex} />
        </button>
        {isUnowned ? (
          <span aria-label={`${card.name} not owned`} className="psl-deck-card-stack-count">
            ×0
          </span>
        ) : showActions ? (
          <>
            {isSelected && onDelete ? <VaultCardDeleteButton cardName={card.name} onDelete={onDelete} /> : null}
            {showsStepper ? (
              <span aria-hidden="true" className="psl-deck-card-stack-count">
                ×{selectedQuantity}
              </span>
            ) : typeof stackCount === "number" && stackCount > 1 ? (
              <span aria-label={`${stackCount} cards in ${card.name} stack`} className="psl-deck-card-stack-count">
                ×{stackCount}
              </span>
            ) : null}
          </>
        ) : (
          <VaultSelectedCardOverlay
            cardName={card.name}
            isVisible={isActionOverlayVisible}
            onDecreaseQuantity={onDecreaseQuantity}
            onDelete={isSelected ? onDelete : undefined}
            onIncreaseQuantity={onIncreaseQuantity}
            selectedQuantity={selectedQuantity}
            stackCount={stackCount}
          />
        )}
        {isIncluded ? <span className="tag is-success psl-included-tag">Included</span> : null}
        {canFlip ? (
          <button
            aria-label={`${isShowingBackFace ? "Show front" : "Show back"} of ${card.name}`}
            aria-pressed={isShowingBackFace}
            className="psl-profile-edit-button psl-vault-transform-button"
            onClick={toggleFace}
            type="button"
          >
            <VaultTransformIcon />
          </button>
        ) : null}
      </div>
      {showsStepper ? (
        <VaultCardStepper
          cardName={card.name}
          onDecrease={onAdd ? () => changeCopies(onDecreaseQuantity) : onDecreaseQuantity}
          onIncrease={onIncreaseQuantity}
          quantity={selectedQuantity}
        />
      ) : showActions && onAdd ? (
        <button
          aria-label={`Add one ${card.name}`}
          className="psl-vault-card-add"
          onClick={() => changeCopies(onAdd)}
          type="button"
        >
          Add
        </button>
      ) : showActions ? (
        // The mockup's row under a card (#788): rarity on the left, set and number on the right; a Vault card's
        // finish follows its rarity (#577), unless it is the default Nonfoil (AID-707). The title keeps both.
        <div className="psl-vault-card-meta">
          <span title={[formatDisplayLabel(card.rarity), finishLabel].filter(Boolean).join(" · ")}>
            {formatDisplayLabel(card.rarity)}
            {finishLabel && finishLabel !== "Nonfoil" ? (
              <span className="psl-vault-card-finish">{finishLabel}</span>
            ) : null}
          </span>
          <span>{`${card.setCode.toUpperCase()} ${card.collectorNumber}`}</span>
        </div>
      ) : finishLabel ? (
        <span className="psl-vault-card-finish">{finishLabel}</span>
      ) : null}
    </article>
  );
}

// A card control never starts the card's drag (mouse or HTML5) nor opens its details.
function stopCardControlDragStart(event: DragEvent<HTMLElement>) {
  event.preventDefault();
  event.stopPropagation();
}

function stopCardControlMouseEvent(event: MouseEvent<HTMLElement>) {
  event.preventDefault();
  event.stopPropagation();
}

// A selected card's − N + (#674): under its tile and in the Vault table's Selected column (#788).
export function VaultCardStepper({
  canIncrease = true,
  cardName,
  onDecrease,
  onIncrease,
  quantity
}: {
  canIncrease?: boolean;
  cardName: string;
  onDecrease?: () => void;
  onIncrease?: () => void;
  quantity: number;
}) {
  return (
    <div className="psl-vault-card-stepper">
      <VaultCardStepButton
        label={`Remove one ${cardName}`}
        onClick={onDecrease}
        symbol={<Minus aria-hidden="true" className="psl-vault-icon" size={14} />}
      />
      <span aria-label={`${quantity} selected ${cardName} card${quantity === 1 ? "" : "s"}`}>{quantity}</span>
      <VaultCardStepButton
        disabled={!canIncrease}
        label={`Add one ${cardName}`}
        onClick={onIncrease}
        symbol={<Plus aria-hidden="true" className="psl-vault-icon" size={14} />}
      />
    </div>
  );
}

function VaultCardStepButton({
  disabled,
  label,
  onClick,
  symbol
}: {
  disabled?: boolean;
  label: string;
  onClick?: () => void;
  symbol: ReactNode;
}) {
  return (
    <button
      aria-label={label}
      className="psl-vault-card-step-button"
      disabled={disabled}
      draggable={false}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.();
      }}
      onDragStart={stopCardControlDragStart}
      onMouseDown={stopCardControlMouseEvent}
      onMouseUp={stopCardControlMouseEvent}
      type="button"
    >
      {symbol}
    </button>
  );
}

function VaultCardDeleteButton({ cardName, onDelete }: { cardName: string; onDelete: () => void }) {
  return (
    <button
      aria-label={`Delete ${cardName}`}
      className="psl-profile-edit-button psl-vault-card-delete-button"
      draggable={false}
      onClick={(event) => {
        event.stopPropagation();
        onDelete();
      }}
      onDragStart={stopCardControlDragStart}
      onMouseDown={stopCardControlMouseEvent}
      onMouseUp={stopCardControlMouseEvent}
      type="button"
    >
      <VaultDeleteIcon />
    </button>
  );
}

export function VaultSelectedCardOverlay({
  cardName,
  isVisible,
  onDecreaseQuantity,
  onDelete,
  onIncreaseQuantity,
  selectedQuantity,
  stackCount
}: {
  cardName: string;
  isVisible: boolean;
  onDecreaseQuantity?: () => void;
  onDelete?: () => void;
  onIncreaseQuantity?: () => void;
  selectedQuantity?: number;
  stackCount?: number;
}) {
  const showSelectedQuantity = typeof selectedQuantity === "number" && selectedQuantity > 0;
  const showStackCount = !showSelectedQuantity && typeof stackCount === "number" && stackCount > 1;
  const stopOverlayDragStart = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const stopOverlayMouseEvent = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <>
      {isVisible && onDelete ? (
        <button
          aria-label={`Delete ${cardName}`}
          className="psl-profile-edit-button psl-vault-card-delete-button"
          draggable={false}
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
          onDragStart={stopOverlayDragStart}
          onMouseDown={stopOverlayMouseEvent}
          onMouseUp={stopOverlayMouseEvent}
          type="button"
        >
          <VaultDeleteIcon />
        </button>
      ) : null}
      {showSelectedQuantity ? (
        <div className="psl-vault-card-quantity-controls">
          {isVisible ? (
            <button
              aria-label={`Remove one ${cardName}`}
              className="psl-profile-edit-button psl-vault-card-quantity-button"
              draggable={false}
              onClick={(event) => {
                event.stopPropagation();
                onDecreaseQuantity?.();
              }}
              onDragStart={stopOverlayDragStart}
              onMouseDown={stopOverlayMouseEvent}
              onMouseUp={stopOverlayMouseEvent}
              type="button"
            >
              <Minus aria-hidden="true" size={14} />
            </button>
          ) : null}
          <span
            aria-label={`${selectedQuantity} selected ${cardName} card${selectedQuantity === 1 ? "" : "s"}`}
            className="psl-deck-card-stack-count"
          >
            ×{selectedQuantity}
          </span>
          {isVisible ? (
            <button
              aria-label={`Add one ${cardName}`}
              className="psl-profile-edit-button psl-vault-card-quantity-button"
              draggable={false}
              onClick={(event) => {
                event.stopPropagation();
                onIncreaseQuantity?.();
              }}
              onDragStart={stopOverlayDragStart}
              onMouseDown={stopOverlayMouseEvent}
              onMouseUp={stopOverlayMouseEvent}
              type="button"
            >
              <Plus aria-hidden="true" size={14} />
            </button>
          ) : null}
        </div>
      ) : showStackCount ? (
        <span
          aria-label={`${stackCount} cards in ${cardName} stack`}
          className="psl-deck-card-stack-count"
        >
          ×{stackCount}
        </span>
      ) : null}
    </>
  );
}

// One of the page's modules as a pane tab (#674): the pane's own, one it can open, or one the other pane shows.
export interface VaultPaneTab extends VaultModuleOption {
  state: "current" | "open" | "other";
  // The workspace's own Vault tab takes dropped cards, as its home tile did.
  acceptsDrops?: boolean;
}

export interface VaultPaneTabDropTarget {
  className: string;
  onDragEnter: (event: DragEvent<HTMLElement>) => void;
  onDragLeave: (event: DragEvent<HTMLElement>) => void;
  onDragOver: (event: DragEvent<HTMLElement>) => void;
  onDrop: (event: DragEvent<HTMLElement>) => void;
  onMouseUp: (event: MouseEvent<HTMLElement>) => void;
}

// The tabs at the top of a pane (#674): they replace the module switch buttons and the pane's home button. A module
// open in the other pane stays in the row, dimmed.
export function VaultPaneTabs({
  dropTarget,
  onOpenModule,
  tabs
}: {
  dropTarget?: VaultPaneTabDropTarget;
  onOpenModule: (module: VaultPaneModuleId) => void;
  tabs: VaultPaneTab[];
}) {
  return (
    <div aria-label="Modules" className="psl-vault-pane-tabs" role="tablist">
      {tabs.map(({ acceptsDrops, detail, id, label, module, state }) => {
        const drop = acceptsDrops && state === "open" ? dropTarget : undefined;
        return (
          <button
            aria-selected={state === "current"}
            className={[
              "psl-vault-pane-tab",
              state === "current" ? "is-active" : null,
              state === "other" ? "is-dimmed" : null,
              drop?.className
            ]
              .filter(Boolean)
              .join(" ")}
            disabled={state === "other"}
            key={id}
            onClick={state === "open" ? () => onOpenModule(id) : undefined}
            onDragEnter={drop?.onDragEnter}
            onDragLeave={drop?.onDragLeave}
            onDragOver={drop?.onDragOver}
            onDrop={drop?.onDrop}
            onMouseUp={drop?.onMouseUp}
            role="tab"
            title={state === "other" ? `${label} is open in the other pane` : detail}
            type="button"
          >
            {module === "Search" ? (
              <Search aria-hidden="true" className="psl-vault-icon" size={15} />
            ) : module === "Vault" ? (
              <Archive aria-hidden="true" className="psl-vault-icon" size={15} />
            ) : (
              <WalletCards aria-hidden="true" className="psl-vault-icon" size={15} />
            )}
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

// A row that shows only while cards are selected (#674): the count, Select all, Select none, then a drag hint and
// the bulk action where the view has one.
export function VaultSelectionBar({
  allSelected,
  bulkAction,
  copies,
  count,
  hint,
  onSelectAll,
  onSelectNone,
  selectAllLabel,
  selectNoneLabel
}: {
  allSelected: boolean;
  bulkAction?: ReactNode;
  copies?: number;
  count: number;
  hint?: string;
  onSelectAll: () => void;
  onSelectNone: () => void;
  selectAllLabel: string;
  selectNoneLabel: string;
}) {
  return (
    <div aria-label="Selection" className="psl-vault-selection-bar" role="group">
      <strong>{count} selected</strong>
      {copies === undefined ? null : <span>{countLabel(copies, "copy", "copies")}</span>}
      <button
        aria-label={selectAllLabel}
        className="psl-vault-selection-link"
        disabled={allSelected}
        onClick={onSelectAll}
        type="button"
      >
        Select all
      </button>
      <button aria-label={selectNoneLabel} className="psl-vault-selection-link" onClick={onSelectNone} type="button">
        Select none
      </button>
      <span className="psl-vault-row-spacer" />
      {hint ? <span className="psl-vault-selection-hint">{hint}</span> : null}
      {bulkAction}
    </div>
  );
}

type VaultManaFilterOption = (typeof VAULT_MANA_FILTERS)[number];
type VaultManaValueFilterOption = (typeof VAULT_MANA_VALUE_OPTIONS)[number];
type VaultRarityFilterOption = (typeof VAULT_RARITY_OPTIONS)[number];

export function VaultCardFilterBar({
  emptyManaMessage,
  emptyManaValueMessage,
  emptyRarityMessage,
  expandedSetGroups,
  filterState,
  hideLandsToggle,
  manaFilterAriaLabel,
  manaOptions,
  manaValueFilterAriaLabel,
  manaValueOptions,
  onClearManaColors,
  onClearManaValues,
  onClearRarities,
  onClearSetCodes,
  onCloseFilter,
  onSearchQueryChange,
  onSetFilterQueryChange,
  onToggleExpandedSetGroup,
  onToggleFilter,
  onToggleManaColor,
  onToggleManaValue,
  onToggleRarity,
  onToggleSetCode,
  onToggleSetGroup,
  paneLayout = false,
  rarityFilterAriaLabel,
  rarityOptions,
  resetAction,
  resultControls,
  searchAction,
  searchAriaLabel,
  searchInputId,
  searchPlaceholder,
  searchQuery,
  selectedManaColors,
  selectedManaValues,
  selectedRarities,
  selectedSetCodes,
  setCatalog,
  setFilterAriaLabel,
  setFilterItems,
  setFilterQuery,
  setListError,
  setSearchAriaLabel = "Search sets",
  totalManaSummaryOptionCount = VAULT_MANA_VALUE_OPTIONS.length
}: {
  emptyManaMessage?: string;
  emptyManaValueMessage?: string;
  emptyRarityMessage?: string;
  expandedSetGroups: string[];
  filterState: VaultFilterName;
  // Season Pool lists only (#469).
  hideLandsToggle?: { checked: boolean; onChange: (hideLands: boolean) => void };
  manaFilterAriaLabel?: string;
  manaOptions: readonly VaultManaFilterOption[];
  manaValueFilterAriaLabel?: string;
  manaValueOptions: readonly VaultManaValueFilterOption[];
  onClearManaColors: () => void;
  onClearManaValues: () => void;
  onClearRarities: () => void;
  onClearSetCodes: () => void;
  onCloseFilter: (filter: VaultFilterFacet) => void;
  onSearchQueryChange: (value: string) => void;
  onSetFilterQueryChange: (value: string) => void;
  onToggleExpandedSetGroup: (groupKey: string) => void;
  onToggleFilter: (filter: VaultFilterFacet) => void;
  onToggleManaColor: (symbol: string) => void;
  onToggleManaValue: (manaValue: string) => void;
  onToggleRarity: (rarity: string) => void;
  onToggleSetCode: (setCode: string) => void;
  onToggleSetGroup: (sets: VaultSetSearchItem[]) => void;
  // The Vault / Deck Builder panes (#674): one filter row (search with Search inside, Set, Colors, Rarity, Mana
  // value), then the filter chips with Clear all while a filter is on, then the results bar.
  paneLayout?: boolean;
  rarityFilterAriaLabel?: string;
  rarityOptions: readonly VaultRarityFilterOption[];
  resetAction: {
    ariaLabel?: string;
    className?: string;
    disabled: boolean;
    label: string;
    onClick: () => void;
  };
  resultControls: ReactNode;
  searchAction?: {
    disabled: boolean;
    label: string;
    onClick: () => void;
  };
  searchAriaLabel: string;
  searchInputId: string;
  searchPlaceholder: string;
  searchQuery: string;
  selectedManaColors: string[];
  selectedManaValues: string[];
  selectedRarities: string[];
  selectedSetCodes: string[];
  // Every set the filter offers before its set search, which names the set chips.
  setCatalog?: readonly VaultSetSearchItem[];
  setFilterAriaLabel?: string;
  setFilterItems: VaultSetFilterItem[];
  setFilterQuery: string;
  setListError?: string | null;
  setSearchAriaLabel?: string;
  totalManaSummaryOptionCount?: number;
}) {
  // A closed Set menu shows nothing, so it builds no row per set on each render (#551).
  const openSetFilterItems = filterState === "set" ? setFilterItems : [];
  const searchButton = searchAction ? (
    <button
      className={paneLayout ? "button is-primary psl-button-inline psl-vault-search-inner-button" : "button psl-vault-toolbar-button"}
      disabled={searchAction.disabled}
      onClick={searchAction.onClick}
      type="button"
    >
      {paneLayout ? null : <Search aria-hidden="true" size={14} />}
      <span>{searchAction.label}</span>
    </button>
  ) : null;
  const searchField = (
      <div className={paneLayout && searchButton ? "field psl-vault-search-field psl-vault-search-field-with-action" : "field psl-vault-search-field"}>
        <div className="control has-icons-left">
          <input
            aria-label={searchAriaLabel}
            className="input"
            id={searchInputId}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            onKeyDown={(event) => {
              // During IME composition, Enter commits the composed text instead.
              if (!searchAction || event.key !== "Enter" || event.nativeEvent.isComposing) {
                return;
              }
              event.preventDefault();
              if (!searchAction.disabled) {
                searchAction.onClick();
              }
            }}
            placeholder={searchPlaceholder}
            type="search"
            value={searchQuery}
          />
          <span className="icon is-left">
            <Search aria-hidden="true" className="psl-vault-icon" size={16} />
          </span>
        </div>
        {paneLayout ? searchButton : null}
      </div>
  );
  const facetDropdowns = (
    <>
      <VaultFilterDropdown
        ariaLabel={setFilterAriaLabel}
        className="psl-vault-set-filter"
        isOpen={filterState === "set"}
        label="Set"
        onClose={() => onCloseFilter("set")}
        onToggle={() => onToggleFilter("set")}
        fieldExtra={paneLayout ? <FilterFieldCount count={selectedSetCodes.length} /> : undefined}
        fieldLayout={paneLayout}
        summary={filterSummary("All", selectedSetCodes.length)}
      >
        <ClearSelectedOption disabled={selectedSetCodes.length === 0} onClear={onClearSetCodes} title="Sets" />
        <div className="control psl-set-filter-search">
          <input
            aria-label={setSearchAriaLabel}
            className="input"
            onChange={(event) => onSetFilterQueryChange(event.target.value)}
            placeholder="Search sets"
            type="search"
            value={setFilterQuery}
          />
        </div>
        <div className="psl-filter-option-list">
          {openSetFilterItems.length > 0 ? (
            openSetFilterItems.map((item) =>
              item.kind === "group" ? (
                <SetFilterGroup
                  expanded={expandedSetGroups.includes(item.groupKey)}
                  groupName={item.groupName}
                  key={item.groupKey}
                  onToggleExpanded={() => onToggleExpandedSetGroup(item.groupKey)}
                  onToggleGroup={() => onToggleSetGroup(item.sets)}
                  onToggleSet={onToggleSetCode}
                  selectedSetCodes={selectedSetCodes}
                  sets={item.sets}
                />
              ) : (
                <SetFilterOption
                  key={item.set.id}
                  onToggle={() => onToggleSetCode(item.set.code)}
                  selected={selectedSetCodes.includes(item.set.code)}
                  set={item.set}
                />
              )
            )
          ) : (
            <p className="psl-filter-empty">No sets match.</p>
          )}
        </div>
        {setListError ? <p className="help is-warning">{setListError}</p> : null}
      </VaultFilterDropdown>

      <VaultFilterDropdown
        ariaLabel={manaFilterAriaLabel}
        className="psl-vault-mana-filter"
        isOpen={filterState === "mana"}
        label={paneLayout ? "Colors" : "Mana"}
        onClose={() => onCloseFilter("mana")}
        onToggle={() => onToggleFilter("mana")}
        fieldExtra={
          paneLayout && selectedManaColors.length > 0 ? (
            <span className="psl-filter-field-pips">
              {manaOptions
                .filter((manaColor) => selectedManaColors.includes(manaColor.symbol))
                .map((manaColor) => (
                  <MagicSymbol className="psl-filter-field-pip" key={manaColor.symbol} symbolClass={manaColor.icon} />
                ))}
            </span>
          ) : undefined
        }
        fieldLayout={paneLayout}
        summary={filterSummary("Any", selectedManaColors.length)}
      >
        <ClearSelectedOption
          disabled={selectedManaColors.length === 0}
          onClear={onClearManaColors}
          title={paneLayout ? "Colors" : "Mana"}
        />
        <div className="psl-filter-option-list psl-vault-mana-filter-list">
          {manaOptions.length > 0 ? (
            manaOptions.map((manaColor) => (
              <label className="psl-filter-option psl-vault-mana-filter-option" key={manaColor.symbol}>
                <input
                  checked={selectedManaColors.includes(manaColor.symbol)}
                  className="psl-checkbox"
                  onChange={() => onToggleManaColor(manaColor.symbol)}
                  type="checkbox"
                />
                <span className="psl-vault-mana-choice">
                  <MagicSymbol className="psl-vault-filter-mana-symbol" symbolClass={manaColor.icon} />
                  <span>{manaColor.symbol}</span>
                </span>
              </label>
            ))
          ) : emptyManaMessage ? (
            <p className="psl-filter-empty">{emptyManaMessage}</p>
          ) : null}
        </div>
      </VaultFilterDropdown>

      <VaultFilterDropdown
        ariaLabel={rarityFilterAriaLabel}
        className="psl-vault-rarity-filter"
        isOpen={filterState === "rarity"}
        label="Rarity"
        onClose={() => onCloseFilter("rarity")}
        onToggle={() => onToggleFilter("rarity")}
        fieldExtra={paneLayout ? <FilterFieldCount count={selectedRarities.length} /> : undefined}
        fieldLayout={paneLayout}
        summary={filterSummary("Any", selectedRarities.length)}
      >
        <ClearSelectedOption disabled={selectedRarities.length === 0} onClear={onClearRarities} title="Rarity" />
        <div className="psl-filter-option-list">
          {rarityOptions.length > 0 ? (
            rarityOptions.map((rarityOption) => (
              <label className="psl-filter-option" key={rarityOption.value}>
                <input
                  checked={selectedRarities.includes(rarityOption.value)}
                  className="psl-checkbox"
                  onChange={() => onToggleRarity(rarityOption.value)}
                  type="checkbox"
                />
                <span aria-hidden="true" className={`psl-rarity-swatch psl-rarity-${rarityOption.value}`} />
                <span>{rarityOption.label}</span>
              </label>
            ))
          ) : emptyRarityMessage ? (
            <p className="psl-filter-empty">{emptyRarityMessage}</p>
          ) : null}
        </div>
      </VaultFilterDropdown>

      <VaultFilterDropdown
        ariaLabel={manaValueFilterAriaLabel}
        className="psl-vault-total-mana-filter"
        isOpen={filterState === "totalMana"}
        label={paneLayout ? "Mana value" : "Total mana"}
        onClose={() => onCloseFilter("totalMana")}
        onToggle={() => onToggleFilter("totalMana")}
        fieldExtra={paneLayout ? <FilterFieldCount count={selectedManaValues.length} /> : undefined}
        fieldLayout={paneLayout}
        summary={filterSummary("Any", selectedManaValues.length, totalManaSummaryOptionCount, "All")}
      >
        <ClearSelectedOption
          disabled={selectedManaValues.length === 0}
          onClear={onClearManaValues}
          title={paneLayout ? "Mana value" : "Total mana"}
        />
        <div className="psl-filter-option-list psl-mana-filter-list">
          {manaValueOptions.length > 0 ? (
            manaValueOptions.map((manaValue) => (
              <label className="psl-filter-option" key={manaValue}>
                <input
                  checked={selectedManaValues.includes(manaValue)}
                  className="psl-checkbox"
                  onChange={() => onToggleManaValue(manaValue)}
                  type="checkbox"
                />
                <span>{manaValue}</span>
              </label>
            ))
          ) : emptyManaValueMessage ? (
            <p className="psl-filter-empty">{emptyManaValueMessage}</p>
          ) : null}
        </div>
      </VaultFilterDropdown>
    </>
  );

  if (paneLayout) {
    const chips = vaultFilterChips({
      onClearManaColors,
      onClearManaValues,
      onClearRarities,
      onClearSetCodes,
      rarityOptions,
      selectedManaColors,
      selectedManaValues,
      selectedRarities,
      selectedSetCodes,
      sets: setCatalog ?? setFilterItems.flatMap((item) => (item.kind === "group" ? item.sets : [item.set]))
    });
    return (
      <>
        <div className="psl-vault-filter-row">
          {searchField}
          {facetDropdowns}
        </div>
        {/* Today's Reset: shown after the filter chips only (#788). */}
        {chips.length === 0 ? null : (
          <div aria-label="Active filters" className="psl-vault-filter-chips" role="group">
            {chips.map((chip) => (
              <button
                aria-label={`Remove filter: ${chip.label}`}
                className="psl-vault-filter-chip"
                key={chip.key}
                onClick={chip.onClear}
                type="button"
              >
                <span>{chip.label}</span>
                <X aria-hidden="true" className="psl-vault-icon" size={12} />
              </button>
            ))}
            <button
              aria-label={resetAction.ariaLabel}
              className="button is-ghost is-small"
              onClick={resetAction.onClick}
              type="button"
            >
              Clear all
            </button>
          </div>
        )}
        {resultControls}
      </>
    );
  }

  return (
    <>
      {searchField}
      {facetDropdowns}

      {searchButton ? <div className="field psl-vault-search-action-field">{searchButton}</div> : null}

      <div className={`field psl-vault-search-action-field ${resetAction.className ?? ""}`.trim()}>
        <button
          aria-label={resetAction.ariaLabel}
          className="button psl-vault-toolbar-button"
          disabled={resetAction.disabled}
          onClick={resetAction.onClick}
          type="button"
        >
          <RotateCcw aria-hidden="true" size={14} />
          <span>{resetAction.label}</span>
        </button>
      </div>

      {hideLandsToggle ? (
        <label className="checkbox psl-vault-hide-lands-toggle">
          <input
            checked={hideLandsToggle.checked}
            onChange={(event) => hideLandsToggle.onChange(event.currentTarget.checked)}
            type="checkbox"
          />{" "}
          Hide lands
        </label>
      ) : null}

      {resultControls}
    </>
  );
}

const MANA_COLOR_NAMES: Record<string, string> = {
  B: "black",
  C: "colorless",
  G: "green",
  R: "red",
  U: "blue",
  W: "white"
};

// "White or blue", "Rare or mythic": a chip names its choices as the mockup does (#674).
function choiceList(choices: string[]): string {
  const text = choices.map((choice) => choice.toLocaleLowerCase()).join(" or ");
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

function vaultFilterChips({
  onClearManaColors,
  onClearManaValues,
  onClearRarities,
  onClearSetCodes,
  rarityOptions,
  selectedManaColors,
  selectedManaValues,
  selectedRarities,
  selectedSetCodes,
  sets
}: {
  onClearManaColors: () => void;
  onClearManaValues: () => void;
  onClearRarities: () => void;
  onClearSetCodes: () => void;
  rarityOptions: readonly VaultRarityFilterOption[];
  selectedManaColors: string[];
  selectedManaValues: string[];
  selectedRarities: string[];
  selectedSetCodes: string[];
  sets: readonly VaultSetSearchItem[];
}): Array<{ key: string; label: string; onClear: () => void }> {
  const chips: Array<{ key: string; label: string; onClear: () => void }> = [];
  if (selectedSetCodes.length > 0) {
    const setNames = new Map(sets.map((set) => [set.code, set.name] as const));
    const names = selectedSetCodes.map((code) => setNames.get(code) ?? code.toLocaleUpperCase());
    chips.push({ key: "set", label: `Set: ${names.join(", ")}`, onClear: onClearSetCodes });
  }
  if (selectedManaColors.length > 0) {
    const names = selectedManaColors.map((symbol) => MANA_COLOR_NAMES[symbol] ?? symbol);
    chips.push({ key: "colors", label: choiceList(names), onClear: onClearManaColors });
  }
  if (selectedRarities.length > 0) {
    const names = selectedRarities.map(
      (rarity) => rarityOptions.find((option) => option.value === rarity)?.label ?? rarity
    );
    chips.push({ key: "rarity", label: choiceList(names), onClear: onClearRarities });
  }
  if (selectedManaValues.length > 0) {
    chips.push({ key: "manaValue", label: `Mana value ${selectedManaValues.join(" or ")}`, onClear: onClearManaValues });
  }
  return chips;
}

export function VaultCardImage({
  card,
  className,
  faceIndex = 0
}: {
  card: VaultCardSummary;
  className: string;
  faceIndex?: number;
}) {
  const imageUrl = vaultCardFaceImageUri(card, faceIndex);

  if (!imageUrl) {
    return (
      <span className={`${className} psl-vault-search-card-image-empty`} role="img" aria-label={card.name}>
        No image
      </span>
    );
  }

  return (
    <CardImage
      alt={card.name}
      className={className}
      draggable={false}
      loading="lazy"
      manaCost={vaultCardFaceDetails(card, faceIndex).manaCost}
      name={card.name}
      src={imageUrl}
    />
  );
}

// A card picture that falls back, when it fails to load, to a framed card with the card's name and, when the
// view has it, mana cost (#683). The frame takes the picture's class, so it fills the same box.
export function CardImage({
  alt,
  className,
  manaCost,
  name,
  ...imageProps
}: Omit<ImgHTMLAttributes<HTMLImageElement>, "alt" | "className" | "onError" | "src"> & {
  alt: string;
  className: string;
  manaCost?: string | null;
  name: string;
  src: string;
}) {
  // A decorative picture (alt "") stays hidden from screen readers when it falls back too.
  const fallbackLabel = alt ? { "aria-label": alt, role: "img" } : { "aria-hidden": true };
  return (
    <FallbackImage
      {...imageProps}
      alt={alt}
      className={className}
      fallback={
        <span {...fallbackLabel} className={`${className} psl-card-image-fallback`} title={imageProps.title}>
          <span className="psl-card-image-fallback-name">
            {name}
            {manaCost ? <ManaCost manaCost={manaCost} /> : null}
          </span>
        </span>
      }
    />
  );
}

export function setSourceCardDragImage(event: DragEvent<HTMLElement>, card: VaultCardSummary) {
  if (typeof event.dataTransfer.setDragImage !== "function") {
    return;
  }

  const imageUrl = vaultCardFaceImageUri(card, 0);
  if (!imageUrl) {
    return;
  }

  const previewWidth = 72;
  const previewHeight = 101;
  const dragImageOffsetX = previewWidth / 2;
  const dragImageOffsetY = Math.round(previewHeight / 2);
  const renderedImage = event.currentTarget.querySelector<HTMLImageElement>(".psl-vault-search-card-image");
  const preview = document.createElement("canvas");
  preview.className = "psl-vault-drag-preview-card";
  preview.setAttribute("aria-hidden", "true");
  preview.width = previewWidth;
  preview.height = previewHeight;
  Object.assign(preview.style, {
    borderRadius: "6px",
    boxShadow: "0 0.55rem 1rem rgba(0, 0, 0, 0.42)",
    height: `${previewHeight}px`,
    left: `${Math.max(0, event.clientX - dragImageOffsetX)}px`,
    pointerEvents: "none",
    position: "fixed",
    top: `${Math.max(0, event.clientY - dragImageOffsetY)}px`,
    width: `${previewWidth}px`,
    zIndex: "2147483647"
  });

  const context = preview.getContext("2d");
  if (!context) {
    return;
  }

  context.fillStyle = "#111827";
  context.fillRect(0, 0, previewWidth, previewHeight);
  if (renderedImage) {
    try {
      context.drawImage(renderedImage, 0, 0, previewWidth, previewHeight);
    } catch {
      // ponytail: drawn fallback is still better than browser default full-tile ghost if image decode lags.
    }
  }
  context.strokeStyle = "rgba(214, 168, 73, 0.82)";
  context.lineWidth = 2;
  context.strokeRect(1, 1, previewWidth - 2, previewHeight - 2);

  document.body.appendChild(preview);
  event.dataTransfer.setDragImage(preview, dragImageOffsetX, dragImageOffsetY);
  window.setTimeout(() => {
    preview.remove();
  }, 250);
}

export function VaultTransformIcon({ size = 13 }: { size?: number }) {
  return <RefreshCcw aria-hidden="true" size={size} />;
}

export function VaultDeleteIcon() {
  return <MagicSymbol className="psl-vault-delete-symbol" symbolClass="ms-x" variant="glyph" />;
}

export function ManaCost({ manaCost }: { manaCost: string }) {
  const symbols = manaSymbols(manaCost);

  if (symbols.length === 0) {
    return null;
  }

  return (
    <span aria-label={`Mana cost ${symbols.join(" ")}`} className="psl-card-modal-mana-cost">
      {symbols.map((symbol, index) => (
        <ManaSymbol key={`${symbol}-${index}`} symbol={symbol} />
      ))}
    </span>
  );
}

export function ManaSymbol({ symbol }: { symbol: string }) {
  const label = manaSymbolLabel(symbol);
  const fontClassName = manaFontClassName(symbol);

  if (fontClassName) {
    return <span aria-label={label} className={`ms ms-cost ms-${fontClassName}`} role="img" title={label} />;
  }

  return (
    <span
      aria-label={label}
      className={`psl-mana-symbol psl-mana-symbol-${manaSymbolClassName(symbol)}`}
      title={label}
    >
      {symbol}
    </span>
  );
}

export function CardTypeIcon({ typeLine }: { typeLine: string | null }) {
  const types = cardTypeTags(typeLine).map((type) => type.toLowerCase());
  const iconType = CARD_TYPE_ICON_ORDER.find((type) => types.includes(type));

  return iconType ? <i aria-hidden="true" className={`ms ms-${iconType} psl-card-type-icon`} /> : null;
}

// Scryfall's one-color set image, or nothing. Decorative only: callers keep the set name as text.
export function SetSymbol({ card }: { card: VaultCardSummary }) {
  return card.setIconSvgUri ? (
    <img alt="" aria-hidden="true" className="psl-set-symbol-image" draggable={false} src={card.setIconSvgUri} />
  ) : null;
}

export function RarityTag({ rarity }: { rarity: string }) {
  return <span className={`tag psl-rarity-tag psl-rarity-tag-${rarityClassName(rarity)}`}>{rarity}</span>;
}

// A filter menu's head line, the mockup's "Sets · Clear selected" (#788).
export function ClearSelectedOption({ disabled, onClear, title }: { disabled: boolean; onClear: () => void; title: string }) {
  return (
    <div className="psl-filter-menu-head">
      <span>{title}</span>
      <button className="psl-filter-clear-option" disabled={disabled} onClick={onClear} type="button">
        Clear selected
      </button>
    </div>
  );
}

// A field's gold count of picked choices (#788), or nothing.
function FilterFieldCount({ count }: { count: number }) {
  return count > 0 ? <span className="psl-filter-field-count">{count}</span> : null;
}

export function VaultFilterDropdown({
  ariaLabel,
  children,
  className = "",
  fieldExtra,
  fieldLayout = false,
  isOpen,
  label,
  onClose,
  onToggle,
  summary
}: {
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  // The Vault / Deck Builder panes (#788): the name inside the field, then its picks (a count or color pips).
  fieldExtra?: ReactNode;
  fieldLayout?: boolean;
  isOpen: boolean;
  label: string;
  onClose: () => void;
  onToggle: () => void;
  summary: string;
}) {
  const closeTimerRef = useRef<number | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, []);

  function clearCloseTimer() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function scheduleClose() {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      onClose();
      closeTimerRef.current = null;
    }, VAULT_FILTER_DROPDOWN_CLOSE_DELAY_MS);
  }

  return (
    <div
      className={["field psl-filter-dropdown", fieldLayout ? "psl-filter-field" : null, className].filter(Boolean).join(" ")}
      // Escape closes the open menu from its button or any of its rows, and focus goes back to the button (#788).
      onKeyDown={(event) => {
        if (event.key === "Escape" && isOpen) {
          event.stopPropagation();
          clearCloseTimer();
          onClose();
          triggerRef.current?.focus();
        }
      }}
      onMouseEnter={clearCloseTimer}
      onMouseLeave={scheduleClose}
      onPointerEnter={clearCloseTimer}
      onPointerLeave={scheduleClose}
    >
      {fieldLayout ? null : <span className="label">{label}</span>}
      <button
        aria-expanded={isOpen}
        aria-label={ariaLabel ?? label}
        className="button psl-filter-dropdown-trigger"
        onClick={() => {
          clearCloseTimer();
          onToggle();
        }}
        ref={triggerRef}
        type="button"
      >
        {fieldLayout ? (
          <>
            <span>{label}</span>
            {fieldExtra}
          </>
        ) : (
          <span>{summary}</span>
        )}
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {isOpen ? <div className="psl-filter-dropdown-menu">{children}</div> : null}
    </div>
  );
}

export function SetFilterGroup({
  expanded,
  groupName,
  onToggleExpanded,
  onToggleGroup,
  onToggleSet,
  selectedSetCodes,
  sets
}: {
  expanded: boolean;
  groupName: string;
  onToggleExpanded: () => void;
  onToggleGroup: () => void;
  onToggleSet: (setCode: string) => void;
  selectedSetCodes: string[];
  sets: VaultSetSearchItem[];
}) {
  const groupIsSelected = sets.every((set) => selectedSetCodes.includes(set.code));
  const groupIsPartly = !groupIsSelected && sets.some((set) => selectedSetCodes.includes(set.code));
  const ExpandIcon = expanded ? ChevronDown : ChevronRight;

  return (
    <div className="psl-set-filter-group">
      <div className="psl-set-filter-group-header">
        <label className="psl-filter-option psl-set-filter-group-option">
          <input
            checked={groupIsSelected}
            className="psl-checkbox"
            onChange={onToggleGroup}
            ref={(input) => {
              if (input) {
                input.indeterminate = groupIsPartly;
              }
            }}
            type="checkbox"
          />
          <span>{groupName}</span>
        </label>
        <button
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${groupName} sets`}
          className="button psl-set-filter-expand"
          onClick={onToggleExpanded}
          type="button"
        >
          <ExpandIcon aria-hidden="true" size={15} />
        </button>
      </div>
      {expanded ? (
        <div className="psl-set-filter-children">
          {sets.map((set) => (
            <SetFilterOption
              key={set.id}
              onToggle={() => onToggleSet(set.code)}
              selected={selectedSetCodes.includes(set.code)}
              set={set}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SetFilterOption({
  onToggle,
  selected,
  set
}: {
  onToggle: () => void;
  selected: boolean;
  set: VaultSetSearchItem;
}) {
  return (
    <label className="psl-filter-option">
      <input checked={selected} className="psl-checkbox" onChange={onToggle} type="checkbox" />
      <span>
        {set.name} ({set.code.toUpperCase()})
      </span>
    </label>
  );
}

export function SourceResultControls({
  actions,
  currentPage,
  firstPageLabel = "First source page",
  lastPageLabel = "Last source page",
  layout = "controls",
  nextPageLabel = "Next source page",
  onOrderChange,
  onPageChange,
  onPageSizeChange,
  order,
  orderAriaLabel = "Order source cards",
  orderOptions = VAULT_CARD_ORDER_OPTIONS,
  pageNavLabel = "Vault source pages",
  pageSelectAriaLabel = "Vault source page",
  pageSize,
  pageSizeAriaLabel = "Cards per page",
  previousPageLabel = "Previous source page",
  rangeText,
  totalCardCountText,
  totalPages
}: {
  // The bar's links beside its count, such as the Weekly Add's "Clear all picks" (#702).
  actions?: ReactNode;
  currentPage: number;
  firstPageLabel?: string;
  lastPageLabel?: string;
  // The Vault / Deck Builder panes' one results bar (#674): the count, then Sort, Show and the pager.
  layout?: "bar" | "controls";
  nextPageLabel?: string;
  onOrderChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  order: VaultCardOrder;
  orderAriaLabel?: string;
  orderOptions?: readonly { label: string; value: VaultCardOrder }[];
  pageNavLabel?: string;
  pageSelectAriaLabel?: string;
  pageSize: number;
  pageSizeAriaLabel?: string;
  previousPageLabel?: string;
  // The bar's count may bold its numbers, as the mockup does (#788).
  rangeText: ReactNode;
  totalCardCountText?: string;
  totalPages: number;
}) {
  const isBar = layout === "bar";
  const pageSizeControl = (
    <label className="psl-vault-inline-select-label psl-vault-page-size-control">
      <span>{isBar ? "Show" : "Display"}</span>
      <select
        aria-label={pageSizeAriaLabel}
        className="select psl-vault-inline-select psl-vault-page-size-select"
        onChange={onPageSizeChange}
        style={isBar ? undefined : { width: vaultNumericSelectWidth(VAULT_PAGE_SIZE_OPTIONS[VAULT_PAGE_SIZE_OPTIONS.length - 1]) }}
        value={pageSize}
      >
        {VAULT_PAGE_SIZE_OPTIONS.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
      {isBar ? null : <span>cards</span>}
    </label>
  );
  const counts = (
    <>
      <span className="psl-vault-source-range">{rangeText}</span>
      {totalCardCountText ? <span className="psl-vault-source-total">{totalCardCountText}</span> : null}
    </>
  );
  const pagination = (
    <nav aria-label={pageNavLabel} className="psl-vault-source-pagination">
      <button
        aria-label={firstPageLabel}
        className="button is-small psl-button-icon"
        disabled={currentPage <= 1}
        onClick={() => onPageChange(1)}
        type="button"
      >
        &lt;&lt;
      </button>
      <button
        aria-label={previousPageLabel}
        className="button is-small psl-button-icon"
        disabled={currentPage <= 1}
        onClick={() => onPageChange(currentPage - 1)}
        type="button"
      >
        &lt;
      </button>
      <label className="psl-vault-inline-select-label psl-vault-page-select-label">
        <select
          aria-label={pageSelectAriaLabel}
          className="select psl-vault-inline-select psl-vault-page-select"
          onChange={(event) => onPageChange(Number(event.target.value))}
          style={isBar ? undefined : { width: vaultNumericSelectWidth(totalPages) }}
          value={currentPage}
        >
          {Array.from({ length: totalPages }, (_, index) => index + 1).map((page) => (
            <option key={page} value={page}>
              {page}
            </option>
          ))}
        </select>
        <span>of {totalPages}</span>
      </label>
      <button
        aria-label={nextPageLabel}
        className="button is-small psl-button-icon"
        disabled={currentPage >= totalPages}
        onClick={() => onPageChange(currentPage + 1)}
        type="button"
      >
        &gt;
      </button>
      <button
        aria-label={lastPageLabel}
        className="button is-small psl-button-icon"
        disabled={currentPage >= totalPages}
        onClick={() => onPageChange(totalPages)}
        type="button"
      >
        &gt;&gt;
      </button>
    </nav>
  );
  const orderControl = (
    <label className="psl-vault-inline-select-label psl-vault-order-control">
      <span>{isBar ? "Sort" : "Order by"}</span>
      <select
        aria-label={orderAriaLabel}
        className="select psl-vault-inline-select psl-vault-order-select"
        onChange={onOrderChange}
        value={order}
      >
        {orderOptions.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );

  if (isBar) {
    return (
      <div className="psl-vault-results-bar">
        <div className="psl-vault-results-count">{counts}</div>
        {actions ? <div className="psl-vault-results-actions">{actions}</div> : null}
        {orderControl}
        {pageSizeControl}
        {pagination}
      </div>
    );
  }

  return (
    <div className="psl-vault-source-result-controls">
      <div className="psl-vault-source-control-side psl-vault-source-control-left">
        {pageSizeControl}
        {counts}
      </div>

      {pagination}

      <div className="psl-vault-source-control-side psl-vault-source-control-right">{orderControl}</div>
    </div>
  );
}

export interface VaultCardFaceDetails {
  colors: string[];
  keywords: string[];
  manaCost: string | null;
  name: string | null;
  oracleText: string | null;
  power: string | null;
  toughness: string | null;
  typeLine: string | null;
}

export interface OracleTextSegment {
  italic: boolean;
  text: string;
}

export const ORACLE_ABILITY_WORD_DELIMITER = " \u2014 ";

export function cardDisplayName(name: string): string {
  return name.replace(/\s+\/\/\s+/g, "/");
}

export function vaultCardFaceImageUri(card: VaultCardSummary, faceIndex: number): string | null {
  const faceImages = vaultCardFaceImageUris(card);
  const imageUris = faceImages[faceIndex] ?? (faceIndex === 0 ? card.imageUris : null);
  if (!imageUris) {
    return null;
  }

  return vaultCardImageUri(imageUris);
}

export function vaultCardFaceImageUris(card: VaultCardSummary): Record<string, unknown>[] {
  const faces = card.imageUris.faces;
  if (!Array.isArray(faces)) {
    return [];
  }

  return faces.filter(isRecord);
}

export function vaultCardFaceDetails(card: VaultCardSummary, faceIndex: number): VaultCardFaceDetails {
  return cardFaceDetails(vaultCardFaceImageUris(card)[faceIndex], faceIndex === 0 ? card : null);
}

// A split, adventure, flip or prepare card's halves: they share the card's one image, so they never flip (#838).
export function cardPartDetails(imageUris: Record<string, unknown>): VaultCardFaceDetails[] {
  const parts = imageUris.parts;
  if (!Array.isArray(parts)) {
    return [];
  }

  // A half with no text at all is bad metadata; with none left, the card's own fields show.
  return parts
    .filter(isRecord)
    .map((part) => cardFaceDetails(part, null))
    .filter(({ manaCost, name, oracleText, power, toughness, typeLine }) =>
      [manaCost, name, oracleText, power, toughness, typeLine].some((value) => value !== null)
    );
}

function cardFaceDetails(face: Record<string, unknown> | undefined, card: VaultCardSummary | null): VaultCardFaceDetails {
  return {
    colors: faceStringArray(face, "colors") ?? card?.colors ?? [],
    keywords: faceStringArray(face, "keywords") ?? card?.keywords ?? [],
    manaCost: faceString(face, "mana_cost") ?? card?.manaCost ?? null,
    name: faceString(face, "name") ?? card?.name ?? null,
    oracleText: faceString(face, "oracle_text") ?? card?.oracleText ?? null,
    power: faceString(face, "power") ?? card?.power ?? null,
    toughness: faceString(face, "toughness") ?? card?.toughness ?? null,
    typeLine: faceString(face, "type_line") ?? card?.typeLine ?? null
  };
}

export function oracleParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

export function cardTypeTags(typeLine: string | null): string[] {
  if (!typeLine) {
    return [];
  }

  return typeLine
    .replace(/\s+[-\u2013\u2014]\s+/g, " ")
    .split(/\s+/)
    .map((typeTag) => typeTag.trim())
    .filter(Boolean);
}

// One icon per card: the first main type in this order wins, so "Artifact Creature" shows creature.
const CARD_TYPE_ICON_ORDER = ["creature", "planeswalker", "battle", "instant", "sorcery", "artifact", "enchantment", "land"];

export function manaSymbols(manaCost: string): string[] {
  const matches = [...manaCost.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]?.trim()).filter(Boolean);

  if (matches.length > 0) {
    return matches;
  }

  return manaCost.trim() ? [manaCost.trim()] : [];
}

export function manaSymbolClassName(symbol: string): string {
  return symbol.replace(/[^a-zA-Z0-9]/g, "-").toUpperCase();
}

const MANA_COLORS = ["w", "u", "b", "r", "g"];
const MANA_HYBRID_PAIRS = ["wu", "wb", "ub", "ur", "br", "bg", "rw", "rg", "gw", "gu"];
// Keep in step with the glyph rules vendored in assets/mana-font/css/mana.css.
const MANA_FONT_CLASS_NAMES = new Set([
  ...Array.from({ length: 21 }, (_, number) => String(number)),
  ...MANA_COLORS,
  "c",
  "x",
  "s",
  "e",
  "tap",
  "untap",
  ...MANA_HYBRID_PAIRS,
  ...MANA_HYBRID_PAIRS.map((pair) => `${pair}p`),
  ...MANA_COLORS.flatMap((color) => [`2${color}`, `c${color}`, `${color}p`])
]);

// Scryfall symbol ("W/U", "2/W", "W/P", "T") to its Mana font class, or null when the vendored subset lacks it.
export function manaFontClassName(symbol: string): string | null {
  const key = symbol.replace(/\//g, "").toLowerCase();
  const className = key === "t" ? "tap" : key === "q" ? "untap" : key;
  return MANA_FONT_CLASS_NAMES.has(className) ? className : null;
}

export function manaSymbolLabel(symbol: string): string {
  const symbolLabels: Record<string, string> = {
    B: "black mana",
    C: "colorless mana",
    G: "green mana",
    R: "red mana",
    U: "blue mana",
    W: "white mana",
    X: "X mana"
  };

  return symbolLabels[symbol.toUpperCase()] ?? `${symbol} mana`;
}

export function rarityClassName(rarity: string): string {
  return rarity.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

export function formatOracleParagraph(paragraph: string): ReactNode[] {
  return oracleTextSegments(paragraph).map((segment, index) => {
    const content = formatTextWithManaSymbols(segment.text, index);

    if (!segment.italic) {
      return content;
    }

    return (
      <em className="psl-card-modal-oracle-emphasis" key={`${index}-${segment.text}`}>
        {content}
      </em>
    );
  });
}

export function formatTextWithManaSymbols(text: string, segmentIndex: number): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;

  for (const match of text.matchAll(/\{([^}]+)\}/g)) {
    const matchStart = match.index ?? 0;
    const symbol = match[1]?.trim();

    if (matchStart > cursor) {
      nodes.push(text.slice(cursor, matchStart));
    }

    if (symbol) {
      nodes.push(<ManaSymbol key={`${segmentIndex}-${matchStart}-${symbol}`} symbol={symbol} />);
    }

    cursor = matchStart + match[0].length;
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }

  return nodes.length > 0 ? nodes : [text];
}

export function oracleTextSegments(paragraph: string): OracleTextSegment[] {
  const segments: OracleTextSegment[] = [];
  const abilityWordEnd = paragraph.indexOf(ORACLE_ABILITY_WORD_DELIMITER);
  let remainingText = paragraph;

  if (abilityWordEnd > 0) {
    const abilityWord = paragraph.slice(0, abilityWordEnd);
    if (isLikelyAbilityWord(abilityWord)) {
      segments.push({ italic: true, text: abilityWord });
      segments.push({ italic: false, text: ORACLE_ABILITY_WORD_DELIMITER });
      remainingText = paragraph.slice(abilityWordEnd + ORACLE_ABILITY_WORD_DELIMITER.length);
    }
  }

  appendReminderTextSegments(segments, remainingText);
  return segments.filter((segment) => segment.text.length > 0);
}

export function appendReminderTextSegments(segments: OracleTextSegment[], text: string) {
  const reminderTextPattern = /\([^()]+\)/g;
  let cursor = 0;

  for (const match of text.matchAll(reminderTextPattern)) {
    const matchStart = match.index ?? 0;
    if (matchStart > cursor) {
      segments.push({ italic: false, text: text.slice(cursor, matchStart) });
    }
    segments.push({ italic: true, text: match[0] });
    cursor = matchStart + match[0].length;
  }

  if (cursor < text.length) {
    segments.push({ italic: false, text: text.slice(cursor) });
  }
}

export function isLikelyAbilityWord(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 40 && !/^choose\b/i.test(trimmed) && !/[.:;!?()[\]{}]/.test(trimmed);
}

export function faceString(face: Record<string, unknown> | undefined, key: string): string | null {
  const value = face?.[key];
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function faceStringArray(face: Record<string, unknown> | undefined, key: string): string[] | null {
  const value = face?.[key];
  if (!Array.isArray(value)) {
    return null;
  }

  return value.filter((item): item is string => typeof item === "string");
}

export async function loadAllVaultSets(): Promise<VaultSetSearchItem[]> {
  const allSets: VaultSetSearchItem[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const page = await searchSets({ limit: VAULT_SET_FILTER_PAGE_SIZE, offset });
    allSets.push(...page.items.map(vaultSetFromSearchItem));
    hasMore = page.pagination.hasMore;
    offset += page.pagination.limit;
  }

  return allSets;
}

// The card search API's largest page.
const VAULT_SET_CARD_PAGE_SIZE = 200;

// Every printing in the given sets, for the Vault's and Season Pool's unowned cards.
export async function loadAllSetCards(setCodes: string[]): Promise<VaultCardSummary[]> {
  const cards: VaultCardSummary[] = [];
  let hasMore = true;

  while (hasMore) {
    const page = await searchCards({ limit: VAULT_SET_CARD_PAGE_SIZE, offset: cards.length, setCodes });
    cards.push(...page.items.map(vaultCardFromSearchItem));
    const { totalCount } = page.pagination;
    // An empty page also stops, so a total that never fills cannot loop forever.
    hasMore = page.items.length > 0 && (totalCount === undefined ? page.pagination.hasMore : cards.length < totalCount);
  }

  return cards;
}

export function vaultSetFromSearchItem(set: SetSearchItem): VaultSetSearchItem {
  return {
    code: set.code.toUpperCase(),
    groupCode: set.groupCode,
    groupName: set.groupName,
    id: set.id,
    name: set.name
  };
}

export function vaultCardFromSearchItem(card: CardSearchItem): VaultCardSummary {
  return {
    cardId: card.id,
    collectorNumber: card.collectorNumber,
    colors: card.colors,
    finishes: card.finishes.length > 0 ? card.finishes.map(formatDisplayLabel) : ["Nonfoil"],
    imageUris: card.imageUris,
    keywords: card.keywords,
    layout: card.layout,
    manaCost: card.manaCost ?? "",
    manaValue: card.cmc ?? "",
    name: card.name,
    oracleText: card.oracleText,
    power: card.power,
    rarity: card.rarity ? formatDisplayLabel(card.rarity) : "Unknown",
    setCode: card.set.code.toUpperCase(),
    setGroupCode: card.set.groupCode,
    setGroupName: card.set.groupName,
    setIconSvgUri: card.set.iconSvgUri,
    setName: card.set.name,
    setReleasedAt: card.set.releasedAt,
    toughness: card.toughness,
    typeLine: card.typeLine ?? ""
  };
}

export function formatDisplayLabel(value: string): string {
  return value
    .split(/[\s_-]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export function facetDeckCards(
  deckCards: VaultCardSummary[],
  facet: VaultFilterFacet,
  filters: VaultCardFilters
): VaultCardSummary[] {
  return deckCards
    .filter((card) =>
      cardMatchesVaultFilters(card, {
        manaColors: facet === "mana" ? [] : filters.manaColors,
        manaValues: facet === "totalMana" ? [] : filters.manaValues,
        query: filters.query,
        rarities: facet === "rarity" ? [] : filters.rarities,
        setCodes: facet === "set" ? [] : filters.setCodes
      })
    );
}

export function setsForCards(cards: VaultCardSummary[]): VaultSetSearchItem[] {
  const sets = new Map<string, VaultSetSearchItem>();
  for (const card of cards) {
    if (!sets.has(card.setCode)) {
      sets.set(card.setCode, {
        code: card.setCode,
        groupCode: card.setGroupCode,
        groupName: card.setGroupName,
        id: `deck-set-${card.setCode.toLowerCase()}`,
        name: card.setName
      });
    }
  }

  return [...sets.values()].sort((firstSet, secondSet) =>
    firstSet.name.localeCompare(secondSet.name, undefined, { sensitivity: "base" })
  );
}

export function cardMatchesVaultFilters(card: VaultCardSummary, filters: VaultCardFilters): boolean {
  const normalizedQuery = filters.query.trim().toLowerCase();
  const normalizedSetCodes = filters.setCodes.map((setCode) => setCode.toLowerCase());
  const normalizedRarities = filters.rarities.map((rarity) => rarity.toLowerCase());

  const queryMatches =
    !normalizedQuery ||
    [card.name, card.setCode, card.setName, card.typeLine, card.rarity].some((value) =>
      value.toLowerCase().includes(normalizedQuery)
    );
  const setMatches =
    normalizedSetCodes.length === 0 || normalizedSetCodes.includes(card.setCode.toLowerCase());
  const manaMatches =
    filters.manaColors.length === 0 ||
    filters.manaColors.some((manaColor) => cardMatchesManaColor(card, manaColor));
  const rarityMatches =
    normalizedRarities.length === 0 || normalizedRarities.includes(card.rarity.toLowerCase());
  const totalManaMatches =
    filters.manaValues.length === 0 ||
    filters.manaValues.some((manaValue) => cardMatchesManaValue(card, manaValue));

  return queryMatches && setMatches && manaMatches && rarityMatches && totalManaMatches;
}

export function cardMatchesManaColor(card: VaultCardSummary, manaColor: string): boolean {
  return manaColor === "C" ? card.colors.length === 0 : card.colors.includes(manaColor);
}

export function cardMatchesManaValue(card: VaultCardSummary, manaValue: string): boolean {
  const numericManaValue = Number.parseInt(card.manaValue, 10);
  if (manaValue === "10+") {
    return Number.isFinite(numericManaValue) && numericManaValue >= 10;
  }
  return card.manaValue === manaValue;
}

export function orderVaultCards(cards: OwnedVaultCard[], order: VaultCardOrder): OwnedVaultCard[] {
  return [...cards].sort((firstCard, secondCard) =>
    order === "quantity_asc"
      ? compareOwnedQuantities(firstCard, secondCard)
      : order === "quantity_desc"
        ? compareOwnedQuantities(secondCard, firstCard)
        : compareVaultCards(firstCard, secondCard, order)
  );
}

export function deckCardStackKey(card: VaultCardSummary): string {
  return normalizeCardName(card.name);
}

export function normalizeCardName(value: string): string {
  return value.trim().toLowerCase();
}

export function deckCardStackFromGroup(group: {
  representativeCard: DeckCardSummary;
  totalQuantity: number;
  uncoveredQuantity: number;
  hasOwnershipWarning: boolean;
  excessQuantity: number;
  hasCopyLimitWarning: boolean;
  name: string;
}): DeckCardStack {
  return {
    card: vaultCardFromDeckCardSummary(group.representativeCard),
    excessQuantity: group.excessQuantity,
    hasCopyLimitWarning: group.hasCopyLimitWarning,
    hasOwnershipWarning: group.hasOwnershipWarning,
    quantity: group.totalQuantity,
    stackKey: normalizeCardName(group.name),
    uncoveredQuantity: group.uncoveredQuantity
  };
}

// A Collection's cards (#283): each saved Vault row from its sets, with every copy, personal and season-held.
export function collectionCardStacks(
  savedOwnedCards: readonly OwnedVaultCard[],
  collection: ProfileDeckCollection
): DeckCardStack[] {
  const setCodes = new Set(collection.sets.map(({ set }) => set.code.toUpperCase()));
  return savedOwnedCards
    .filter((ownedCard) => ownedCard.quantity > 0 && setCodes.has(ownedCard.setCode.toUpperCase()))
    .map((ownedCard) => ({
      card: ownedCard,
      excessQuantity: 0,
      hasCopyLimitWarning: false,
      hasOwnershipWarning: false,
      quantity: ownedCard.quantity,
      stackKey: ownedCard.ownershipId,
      uncoveredQuantity: 0
    }));
}

export function orderDeckCardStacks(deckCardStacks: DeckCardStack[], order: VaultCardOrder): DeckCardStack[] {
  return [...deckCardStacks].sort((firstDeckCardStack, secondDeckCardStack) =>
    compareVaultCards(firstDeckCardStack.card, secondDeckCardStack.card, order)
  );
}

export function deckCardTotal(deckCards: DeckCard[]): number {
  return deckCards.length;
}

export function vaultDeckTotalCardCount(deck: VaultDeck): number {
  // A Collection's count comes from the server, which works it out from the Vault (#283).
  if (deck.isCollection) {
    return deck.cardCount;
  }
  if (deck.isLoaded) {
    return deckCardTotal(deck.cards);
  }

  return deck.cardCount + deck.cards.length;
}

export function totalCardCountLabel(totalCardCount: number): string {
  return countLabel(totalCardCount, "total card");
}

// A Collection's count, with no size target (#283): "1 card", "4 cards".
export function deckCardCountLabel(cardCount: number): string {
  return countLabel(cardCount, "card");
}

export function deckCardSummaryFromVaultCard(card: VaultCardSummary): DeckCardSummary {
  return {
    id: card.cardId,
    name: card.name,
    set: {
      code: card.setCode.toLowerCase(),
      groupCode: card.setGroupCode,
      groupName: card.setGroupName,
      id: `deck-set-${card.setCode.toLowerCase()}`,
      name: card.setName,
      releasedAt: card.setReleasedAt,
      iconSvgUri: card.setIconSvgUri
    },
    collectorNumber: card.collectorNumber,
    rarity: card.rarity.toLowerCase(),
    manaCost: card.manaCost || null,
    cmc: Number.isFinite(Number.parseInt(card.manaValue, 10))
      ? Number.parseInt(card.manaValue, 10)
      : null,
    colors: card.colors,
    typeLine: card.typeLine || null,
    oracleText: card.oracleText,
    imageUris: card.imageUris
  };
}

export function vaultCardFromDeckCardSummary(card: DeckCardSummary): VaultCardSummary {
  return {
    cardId: card.id,
    collectorNumber: card.collectorNumber,
    colors: card.colors,
    finishes: [],
    imageUris: card.imageUris,
    keywords: [],
    layout: null,
    manaCost: card.manaCost ?? "",
    manaValue: card.cmc === null ? "" : String(card.cmc),
    name: card.name,
    oracleText: card.oracleText,
    power: null,
    rarity: card.rarity ? formatDisplayLabel(card.rarity) : "Unknown",
    setCode: card.set.code.toUpperCase(),
    setGroupCode: card.set.groupCode,
    setGroupName: card.set.groupName,
    setIconSvgUri: card.set.iconSvgUri,
    setName: card.set.name,
    setReleasedAt: card.set.releasedAt,
    toughness: null,
    typeLine: card.typeLine ?? ""
  };
}

export function deckDraftCardFromDeckCard(card: DeckCard): DeckDraftCard {
  return {
    card: deckCardSummaryFromVaultCard(card.card),
    selectedCardId: card.selectedCardId
  };
}

export function deckCardFromDraftCard(card: DeckDraftCard): DeckCard {
  return {
    card: vaultCardFromDeckCardSummary(card.card),
    selectedCardId: card.selectedCardId
  };
}

export function removeOneDeckCardPerStack(cards: DeckCard[], stackKeys: string[]): DeckCard[] {
  const remainingRemovals = new Map<string, number>();
  for (const stackKey of stackKeys) {
    remainingRemovals.set(stackKey, (remainingRemovals.get(stackKey) ?? 0) + 1);
  }

  return cards.filter((card) => {
    const stackKey = deckCardStackKey(card.card);
    const remainingRemovalCount = remainingRemovals.get(stackKey) ?? 0;
    if (remainingRemovalCount <= 0) {
      return true;
    }

    remainingRemovals.set(stackKey, remainingRemovalCount - 1);
    return false;
  });
}

export function mergeProfileDeckSummaries(currentDecks: VaultDeck[], summaries: ProfileDeckSummary[]): VaultDeck[] {
  const mergedDecks = summaries.map((summary) => {
    const existingDeck = currentDecks.find((deck) => deck.deckId === summary.id);
    return {
      ...profileVaultDeckFromSummary(summary),
      cards: existingDeck ? cloneDeckCards(existingDeck.cards) : [],
      savedCards: existingDeck ? cloneDeckCards(existingDeck.savedCards) : [],
      version: existingDeck?.version ?? null,
      isLoaded: existingDeck?.isLoaded ?? false,
      // Summaries carry no sets; keep the ones a loaded Collection detail brought (#283).
      collection: existingDeck?.collection ?? null
    };
  });
  const mergedDeckIds = new Set(mergedDecks.map((deck) => deck.deckId));
  return [...mergedDecks, ...currentDecks.filter((deck) => !mergedDeckIds.has(deck.deckId))];
}

export function mergeSeasonDeckSummaries(currentDecks: VaultDeck[], summaries: SeasonDeckSummary[]): VaultDeck[] {
  const mergedDecks = summaries.map((summary) => {
    const existingDeck = currentDecks.find((deck) => deck.deckId === summary.id);
    return {
      ...seasonVaultDeckFromSummary(summary),
      cards: existingDeck ? cloneDeckCards(existingDeck.cards) : [],
      savedCards: existingDeck ? cloneDeckCards(existingDeck.savedCards) : [],
      version: existingDeck?.version ?? null,
      isLoaded: existingDeck?.isLoaded ?? false,
      // Summaries carry no match list; keep the one a loaded detail brought.
      matches: existingDeck?.matches ?? null
    };
  });
  const mergedDeckIds = new Set(mergedDecks.map((deck) => deck.deckId));
  return [...mergedDecks, ...currentDecks.filter((deck) => !mergedDeckIds.has(deck.deckId))];
}

export function profileVaultDeckFromSummary(summary: ProfileDeckSummary): VaultDeck {
  return {
    cards: [],
    cardCount: summary.cardCount,
    collection: null,
    colorIdentity: summary.colorIdentity,
    coverCardPrintingId: summary.coverCardPrintingId,
    deckId: summary.id,
    deckSize: summary.minimumLegalCardCount,
    isCollection: summary.isCollection,
    isLoaded: false,
    keyCards: summary.keyCards,
    manaCurve: summary.manaCurve,
    matches: null,
    maxCopiesPerCard: null,
    name: summary.name,
    ownerUserId: null,
    representativeCard: summary.representativeCard,
    savedCards: [],
    stats: null,
    updatedAt: summary.updatedAt,
    version: null
  };
}

export function profileVaultDeckFromDetail(currentDeck: VaultDeck, detail: ProfileDeckDetail): VaultDeck {
  const cards = profileDeckDraftFromDetail(detail).map(deckCardFromDraftCard);
  return {
    ...currentDeck,
    cards: cloneDeckCards(cards),
    cardCount: detail.cardCount,
    collection: detail.collection,
    colorIdentity: detail.colorIdentity,
    coverCardPrintingId: detail.coverCardPrintingId,
    deckSize: detail.minimumLegalCardCount,
    isCollection: detail.isCollection,
    isLoaded: true,
    keyCards: detail.keyCards,
    manaCurve: detail.manaCurve,
    name: detail.name,
    representativeCard: detail.representativeCard,
    savedCards: cloneDeckCards(cards),
    updatedAt: detail.updatedAt,
    version: detail.version
  };
}

export function seasonVaultDeckFromSummary(summary: SeasonDeckSummary): VaultDeck {
  return {
    cards: [],
    cardCount: summary.cardCount,
    collection: null,
    colorIdentity: summary.colorIdentity,
    coverCardPrintingId: summary.coverCardPrintingId,
    deckId: summary.id,
    deckSize: summary.minimumLegalCardCount,
    isCollection: false,
    isLoaded: false,
    keyCards: summary.keyCards,
    manaCurve: summary.manaCurve,
    matches: null,
    maxCopiesPerCard: summary.maxCopiesPerCard,
    name: summary.name,
    ownerUserId: summary.ownerUserId,
    representativeCard: summary.representativeCard,
    savedCards: [],
    stats: summary.stats,
    updatedAt: summary.updatedAt,
    version: null
  };
}

export function seasonVaultDeckFromDetail(currentDeck: VaultDeck, detail: SeasonDeckDetail): VaultDeck {
  const cards = seasonDeckDraftFromDetail(detail).map(deckCardFromDraftCard);
  return {
    ...currentDeck,
    cards: cloneDeckCards(cards),
    cardCount: detail.cardCount,
    colorIdentity: detail.colorIdentity,
    coverCardPrintingId: detail.coverCardPrintingId,
    deckSize: detail.minimumLegalCardCount,
    isLoaded: true,
    keyCards: detail.keyCards,
    manaCurve: detail.manaCurve,
    matches: detail.matches,
    maxCopiesPerCard: detail.maxCopiesPerCard,
    name: detail.name,
    ownerUserId: detail.ownerUserId,
    representativeCard: detail.representativeCard,
    stats: detail.stats,
    savedCards: cloneDeckCards(cards),
    updatedAt: detail.updatedAt,
    version: detail.version
  };
}

// The finishes a card's list names, as stored values; the list may hold display labels.
export function cardFinishes(finishes: readonly string[]): CardFinish[] {
  return finishes
    .map((finish) => finish.toLowerCase())
    .filter((finish): finish is CardFinish => finish === "nonfoil" || finish === "foil" || finish === "etched");
}

// A card added to the Vault joins its printing's row in the preferred finish (#577).
export function addCardsToOwnedVault(ownedCards: OwnedVaultCard[], cardsToAdd: VaultCardSummary[]): OwnedVaultCard[] {
  const nextOwnedCards = [...ownedCards];
  for (const card of cardsToAdd) {
    const finish = preferredFinish(cardFinishes(card.finishes));
    const existingIndex = nextOwnedCards.findIndex(
      (ownedCard) => ownedCard.cardId === card.cardId && ownedCard.finish === finish
    );
    if (existingIndex >= 0) {
      const existingOwnedCard = nextOwnedCards[existingIndex];
      nextOwnedCards[existingIndex] = {
        ...existingOwnedCard,
        personalQuantity: existingOwnedCard.personalQuantity + 1,
        quantity: existingOwnedCard.quantity + 1
      };
      continue;
    }

    nextOwnedCards.push(createOwnedVaultCard(card, finish, 1));
  }

  return nextOwnedCards;
}

// An unsaved Vault row: `quantity` of the player's own copies of the card in `finish`.
export function createOwnedVaultCard(
  card: VaultCardSummary,
  finish: CardFinish,
  quantity: number,
  printingFinishes = cardFinishes(card.finishes)
): OwnedVaultCard {
  return {
    ...card,
    finish,
    finishes: [formatDisplayLabel(finish)],
    ownershipId: `draft-${card.cardId}-${finish}`,
    personalQuantity: quantity,
    printingFinishes,
    seasonFloorQuantity: 0,
    seasonHolds: [],
    quantity
  };
}

// Change finish on a Vault card (#577): moves the player's own copies to the printing's row in
// `toFinish`, a draft change Save Vault keeps. Season-held copies stay; their finish follows the pool.
export function withMovedVaultFinish(
  ownedCards: OwnedVaultCard[],
  ownershipId: string,
  toFinish: CardFinish,
  quantity: number
): OwnedVaultCard[] {
  const source = ownedCards.find((ownedCard) => ownedCard.ownershipId === ownershipId);
  const moved = Math.min(quantity, source?.personalQuantity ?? 0);
  if (!source || moved <= 0 || source.finish === toFinish) {
    return ownedCards;
  }
  const isTarget = (ownedCard: OwnedVaultCard) => ownedCard.cardId === source.cardId && ownedCard.finish === toFinish;
  const withCopies = (ownedCard: OwnedVaultCard, change: number) => ({
    ...ownedCard,
    personalQuantity: ownedCard.personalQuantity + change,
    quantity: ownedCard.quantity + change
  });
  const nextOwnedCards = ownedCards.flatMap((ownedCard) => {
    if (ownedCard === source) {
      return ownedCard.quantity > moved ? [withCopies(ownedCard, -moved)] : [];
    }
    return [isTarget(ownedCard) ? withCopies(ownedCard, moved) : ownedCard];
  });
  return ownedCards.some(isTarget)
    ? nextOwnedCards
    : [...nextOwnedCards, createOwnedVaultCard(source, toFinish, moved, source.printingFinishes)];
}

const UNOWNED_OWNERSHIP_PREFIX = "unowned:";

// Unowned printings never join the owned list; their own key keeps them out of selection and saves.
export function unownedVaultCard(card: VaultCardSummary): OwnedVaultCard {
  return {
    ...card,
    finish: preferredFinish(cardFinishes(card.finishes)),
    ownershipId: `${UNOWNED_OWNERSHIP_PREFIX}${card.cardId}`,
    personalQuantity: 0,
    seasonFloorQuantity: 0,
    seasonHolds: [],
    quantity: 0
  };
}

export function isUnownedVaultCard(card: OwnedVaultCard): boolean {
  return card.ownershipId.startsWith(UNOWNED_OWNERSHIP_PREFIX);
}

// Printings count each card once, since Season Pool entries are per finish.
export function vaultCardTotalsLabel(
  ownedCards: OwnedVaultCard[],
  completion: { owned: number; total: number } | null
): string {
  const printings = new Set(ownedCards.map((card) => card.cardId)).size;
  const copies = ownedCards.reduce((total, card) => total + card.quantity, 0);
  const counts = `${countLabel(printings, "printing")} · ${countLabel(copies, "copy", "copies")}`;
  return completion ? `${formatCount(completion.owned)} / ${formatCount(completion.total)} owned · ${counts}` : counts;
}

export function ownedVaultCardFromProfileVaultEntry(entry: ProfileVaultEntry): OwnedVaultCard {
  return {
    cardId: entry.card.id,
    collectorNumber: entry.card.collectorNumber,
    colors: entry.card.colors,
    finish: entry.finish,
    finishes: [formatDisplayLabel(entry.finish)],
    imageUris: entry.card.imageUris,
    keywords: [],
    layout: null,
    manaCost: entry.card.manaCost ?? "",
    manaValue: entry.card.cmc ?? "",
    name: entry.card.name,
    oracleText: entry.card.oracleText,
    ownershipId: entry.id,
    personalQuantity: entry.personalQuantity,
    power: null,
    printingFinishes: cardFinishes(entry.card.finishes),
    quantity: entry.totalQuantity,
    rarity: entry.card.rarity ? formatDisplayLabel(entry.card.rarity) : "Unknown",
    seasonFloorQuantity: entry.seasonFloorQuantity,
    seasonHolds: entry.seasonHolds,
    setCode: entry.card.set.code.toUpperCase(),
    setGroupCode: entry.card.set.groupCode,
    setGroupName: entry.card.set.groupName,
    setIconSvgUri: entry.card.set.iconSvgUri,
    setName: entry.card.set.name,
    setReleasedAt: entry.card.set.releasedAt,
    toughness: null,
    typeLine: entry.card.typeLine ?? ""
  };
}

export function ownedVaultCardFromSeasonCardPoolEntry(entry: CardPoolEntry): OwnedVaultCard {
  return {
    cardId: entry.card.id,
    collectorNumber: entry.card.collectorNumber,
    colors: entry.card.colors,
    finish: entry.finish,
    finishes: [formatDisplayLabel(entry.finish)],
    imageUris: entry.card.imageUris,
    isIncluded: entry.includedBasicLand,
    keywords: [],
    layout: null,
    manaCost: entry.card.manaCost ?? "",
    manaValue: entry.card.cmc ?? "",
    name: entry.card.name,
    oracleText: entry.card.oracleText,
    ownershipId: entry.id,
    personalQuantity: entry.quantity,
    poolEntry: entry,
    power: null,
    quantity: entry.quantity,
    rarity: entry.card.rarity ? formatDisplayLabel(entry.card.rarity) : "Unknown",
    seasonFloorQuantity: 0,
    seasonHolds: [],
    setCode: entry.card.set.code.toUpperCase(),
    setGroupCode: entry.card.set.groupCode,
    setGroupName: entry.card.set.groupName,
    setIconSvgUri: entry.card.set.iconSvgUri,
    setName: entry.card.set.name,
    setReleasedAt: entry.card.set.releasedAt,
    toughness: null,
    typeLine: entry.card.typeLine ?? ""
  };
}

export function safeVaultPersistenceError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }

  return fallback;
}

export function safeDeckPersistenceError(error: unknown, fallback: string): string {
  return safeVaultPersistenceError(error, fallback);
}

export function compareVaultCards(
  firstCard: VaultCardSummary,
  secondCard: VaultCardSummary,
  order: VaultCardOrder
): number {
  switch (order) {
    case "name_desc":
      return compareCardNames(secondCard, firstCard);
    case "collector_number_asc":
      return compareCollectorNumbers(firstCard, secondCard);
    case "collector_number_desc":
      return compareCollectorNumbers(secondCard, firstCard);
    case "mana_asc":
      return compareManaValues(firstCard, secondCard);
    case "mana_desc":
      return compareManaValues(secondCard, firstCard);
    case "rarity_asc":
      return compareRarities(firstCard, secondCard);
    case "rarity_desc":
      return compareRarities(secondCard, firstCard);
    case "set_asc":
      return compareSets(firstCard, secondCard);
    case "set_desc":
      return compareSets(secondCard, firstCard);
    case "released_asc":
      return compareReleaseDates(firstCard, secondCard);
    case "released_desc":
      return compareReleaseDates(secondCard, firstCard);
    // A card summary has no owned quantity; orderVaultCards sorts owned cards by it.
    case "name_asc":
    default:
      return compareCardNames(firstCard, secondCard);
  }
}

export function compareCardNames(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return firstCard.name.localeCompare(secondCard.name, undefined, { sensitivity: "base" });
}

export function compareCollectorNumbers(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return firstCard.collectorNumber.localeCompare(secondCard.collectorNumber, undefined, {
    numeric: true,
    sensitivity: "base"
  });
}

export function compareManaValues(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return numericManaValue(firstCard) - numericManaValue(secondCard) || compareCardNames(firstCard, secondCard);
}

export function compareRarities(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return rarityRank(firstCard) - rarityRank(secondCard) || compareCardNames(firstCard, secondCard);
}

export function compareSets(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return (
    firstCard.setName.localeCompare(secondCard.setName, undefined, { sensitivity: "base" }) ||
    compareCollectorNumbers(firstCard, secondCard)
  );
}

// Release dates are YYYY-MM-DD, so they compare as text; an unknown date sorts as the oldest.
export function compareReleaseDates(firstCard: VaultCardSummary, secondCard: VaultCardSummary): number {
  return (
    (firstCard.setReleasedAt ?? "").localeCompare(secondCard.setReleasedAt ?? "") || compareSets(firstCard, secondCard)
  );
}

export function compareOwnedQuantities(firstCard: OwnedVaultCard, secondCard: OwnedVaultCard): number {
  return firstCard.quantity - secondCard.quantity || compareCardNames(firstCard, secondCard);
}

export function numericManaValue(card: VaultCardSummary): number {
  const value = Number.parseInt(card.manaValue, 10);
  return Number.isFinite(value) ? value : 0;
}

export function rarityRank(card: VaultCardSummary): number {
  return VAULT_RARITY_ORDER.get(card.rarity.toLowerCase()) ?? 0;
}

export function vaultPagination(
  totalCount: number,
  pageSize: number,
  requestedPage: number,
  noun = "card"
): {
  currentPage: number;
  endIndex: number;
  rangeText: string;
  startIndex: number;
  totalCount: number;
  totalPages: number;
} {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const currentPage = Math.min(totalPages, Math.max(1, requestedPage));
  const startIndex = totalCount === 0 ? 0 : (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalCount);
  const range =
    totalCount === 0
      ? "0"
      : startIndex + 1 === endIndex
        ? formatCount(endIndex)
        : `${formatCount(startIndex + 1)}-${formatCount(endIndex)}`;

  return {
    currentPage,
    endIndex,
    rangeText: `${range} out of ${countLabel(totalCount, noun)}`,
    startIndex,
    totalCount,
    totalPages
  };
}

// A results bar's "1–100 of 237" (#788).
export function vaultRangeOfTotal({
  endIndex,
  startIndex,
  totalCount
}: {
  endIndex: number;
  startIndex: number;
  totalCount: number;
}): string {
  const range =
    totalCount === 0
      ? "0"
      : startIndex + 1 === endIndex
        ? formatCount(endIndex)
        : `${formatCount(startIndex + 1)}–${formatCount(endIndex)}`;
  return `${range} of ${formatCount(totalCount)}`;
}

// The mockup's results bar bolds each number or range in its count (#788).
export function boldCounts(text: string): ReactNode {
  return text
    .split(/(\d[\d,]*(?:–\d[\d,]*)?)/)
    .map((part, index) => (index % 2 === 1 ? <b key={index}>{part}</b> : part));
}

export function searchResultTotalCount(results: VaultSearchResults | null): number {
  if (!results) {
    return 0;
  }

  return results.pagination.totalCount ?? results.pagination.offset + results.items.length;
}

export function vaultSearchPagination(
  results: VaultSearchResults | null,
  pageSize: number,
  requestedPage: number
): {
  currentPage: number;
  endIndex: number;
  rangeText: string;
  startIndex: number;
  totalCount: number;
  totalPages: number;
} {
  if (!results) {
    return vaultPagination(0, pageSize, requestedPage);
  }

  const totalCount = searchResultTotalCount(results);
  const limit = results.pagination.limit || pageSize;
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  const currentPage = Math.min(
    totalPages,
    Math.max(1, Math.floor(results.pagination.offset / limit) + 1)
  );
  const startIndex = totalCount === 0 ? 0 : results.pagination.offset;
  const endIndex = Math.min(results.pagination.offset + results.items.length, totalCount);
  const range =
    totalCount === 0
      ? "0"
      : startIndex + 1 === endIndex
        ? formatCount(endIndex)
        : `${formatCount(startIndex + 1)}-${formatCount(endIndex)}`;

  return {
    currentPage,
    endIndex,
    rangeText: `${range} out of ${countLabel(totalCount, "card")}`,
    startIndex,
    totalCount,
    totalPages
  };
}

export function paginateVaultCards<TCard extends VaultCardSummary>(
  cards: TCard[],
  pagination: { endIndex: number; startIndex: number }
): TCard[] {
  return cards.slice(pagination.startIndex, pagination.endIndex);
}

export function paginateDeckCardStacks(
  deckCardStacks: DeckCardStack[],
  pagination: { endIndex: number; startIndex: number }
): DeckCardStack[] {
  return deckCardStacks.slice(pagination.startIndex, pagination.endIndex);
}

export function vaultNumericSelectWidth(maxValue: number) {
  const digitCount = String(maxValue).length;
  return `${Math.max(4.2, digitCount * 0.65 + 2.25).toFixed(2)}rem`;
}

export function sourceCardSelectionKey(card: VaultCardSummary): string {
  return `source:${card.cardId}:${card.setCode}:${card.collectorNumber}:${normalizeCardName(card.name)}`;
}

export function vaultCardSelectionKey(card: OwnedVaultCard): string {
  return `vault:${card.ownershipId}`;
}

// A season deck plays any number of basic lands, so one selection of an included copy may hold this many.
export const INCLUDED_BASIC_LAND_SELECTION_LIMIT = 20;

// How many copies one selection of a Vault or Season Pool card may hold.
export function vaultCardSelectionLimit(card: OwnedVaultCard): number {
  return card.isIncluded ? INCLUDED_BASIC_LAND_SELECTION_LIMIT : card.quantity;
}

export function deckCardSelectionKey(deckId: string, stackKey: string): string {
  return `deck:${deckId}:${stackKey}`;
}

export function filterSetsForQuery(sets: VaultSetSearchItem[], query: string): VaultSetSearchItem[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return sets;
  }

  return sets.filter((set) =>
    [set.name, set.code, set.groupName ?? ""].some((value) => value.toLowerCase().includes(normalizedQuery))
  );
}

export function groupSetFilterItems(sets: VaultSetSearchItem[]): VaultSetFilterItem[] {
  const setsByGroup = new Map<string, VaultSetSearchItem[]>();
  for (const set of sets) {
    const groupKey = setGroupKey(set);
    setsByGroup.set(groupKey, [...(setsByGroup.get(groupKey) ?? []), set]);
  }

  const emittedGroups = new Set<string>();
  const items: VaultSetFilterItem[] = [];
  for (const set of sets) {
    const groupKey = setGroupKey(set);
    const groupedSets = setsByGroup.get(groupKey) ?? [set];
    if (groupedSets.length > 1) {
      if (!emittedGroups.has(groupKey)) {
        items.push({ groupKey, groupName: set.groupName ?? set.name, kind: "group", sets: groupedSets });
        emittedGroups.add(groupKey);
      }
      continue;
    }

    items.push({ kind: "set", set });
  }

  return items;
}

// A set the card sync has not grouped yet is its own group.
function setGroupKey(set: VaultSetSearchItem): string {
  return (set.groupCode ?? set.code).toLowerCase();
}

export function filterSummary(
  emptyLabel: string,
  count: number,
  total?: number,
  allLabel = "All selected"
): string {
  if (count === 0) {
    return emptyLabel;
  }
  if (total !== undefined && count === total) {
    return allLabel;
  }
  return `${count}`;
}

export function vaultCardImageUri(imageUris: Record<string, unknown>): string | null {
  return (
    imageUri(imageUris, "normal") ??
    imageUri(imageUris, "large") ??
    imageUri(imageUris, "small") ??
    imageUri(imageUris, "png")
  );
}

// A deck cover's image: Scryfall's art crop of the card, else the full card image (#467).
export function vaultCardArtUri(imageUris: Record<string, unknown>): string | null {
  return imageUri(imageUris, "art_crop") ?? vaultCardImageUri(imageUris);
}

export function imageUri(imageUris: Record<string, unknown>, key: string): string | null {
  const value = imageUris[key];
  return typeof value === "string" ? value : null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
