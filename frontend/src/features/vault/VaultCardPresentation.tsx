import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  Minus,
  Plus,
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
  type MouseEvent,
  type ReactNode
} from "react";

import {
  searchSets,
  type CardSearchItem,
  type SetSearchItem
} from "../../api/cards";
import { ApiClientError } from "../../api/client";
import {
  type DeckCardSummary,
  type ProfileDeckDetail,
  type ProfileDeckSummary,
  type SeasonDeckDetail,
  type SeasonDeckSummary
} from "../../api/decks";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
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
  VAULT_SET_GROUP_SUFFIXES,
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
  type VaultModule,
  type VaultSetFilterItem,
  type VaultSetSearchItem
} from "./vaultDeckBuilderTypes";
import {
  profileDeckDraftFromDetail,
  seasonDeckDraftFromDetail,
  type DeckDraftCard
} from "../decks/deckDrafts";
import { cloneDeckCards } from "./vaultDeckBuilderState";
import { loadCardPool, type CardPoolEntry } from "../../api/vault";
import type { ProfileVaultEntry } from "../../api/profile";

function vaultModuleLabel(module: VaultModule, isSeasonWorkspace = false): string {
  switch (module) {
    case "Search":
      return "Card Search";
    case "Vault":
      return isSeasonWorkspace ? "Season Pool" : "Vault";
    case "Deck":
      return "Decks";
  }
}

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
  isSelected,
  isDraggable = false,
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
  stackCount
}: {
  card: VaultCardSummary;
  isSelected: boolean;
  isDraggable?: boolean;
  onDecreaseQuantity?: () => void;
  onDragEnd?: () => void;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
  onDelete?: () => void;
  onIncreaseQuantity?: () => void;
  onMouseDown?: (event: MouseEvent<HTMLElement>) => void;
  onMouseUp?: () => void;
  onSelectionChange: (isSelected: boolean) => void;
  onSelect: (card: VaultCardSummary) => void;
  selectedQuantity?: number;
  selectionMode: boolean;
  stackCount?: number;
}) {
  const [isActionOverlayVisible, setIsActionOverlayVisible] = useState(false);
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
    selectionMode ? "psl-vault-search-card-tile-selection-mode" : null,
    isSelected ? "psl-vault-search-card-tile-selected" : null
  ]
    .filter(Boolean)
    .join(" ");

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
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
    >
      <div className="psl-vault-search-card-frame">
        <label className="psl-vault-card-selection-hotspot">
          <input
            aria-label={`Select ${card.name}`}
            checked={isSelected}
            className="psl-vault-card-select-checkbox"
            onChange={(event) => onSelectionChange(event.currentTarget.checked)}
            type="checkbox"
          />
        </label>
        <button
          aria-label={`View details for ${card.name}`}
          className="psl-vault-search-card-button"
          draggable={isDraggable || undefined}
          onDragEnd={onDragEnd}
          onDragStart={onDragStart}
          onMouseDown={onMouseDown}
          onMouseUp={onMouseUp}
          onClick={() => onSelect(card)}
          type="button"
        >
          <VaultCardImage card={card} className="psl-vault-search-card-image" faceIndex={shownFaceIndex} />
        </button>
        <VaultSelectedCardOverlay
          cardName={card.name}
          isVisible={isActionOverlayVisible}
          onDecreaseQuantity={onDecreaseQuantity}
          onDelete={isSelected ? onDelete : undefined}
          onIncreaseQuantity={onIncreaseQuantity}
          selectedQuantity={selectedQuantity}
          stackCount={stackCount}
        />
        {canFlip ? (
          <button
            aria-label={`${isShowingBackFace ? "Show front" : "Show back"} of ${card.name}`}
            aria-pressed={isShowingBackFace}
            className="psl-profile-edit-button psl-vault-transform-button"
            onClick={toggleFace}
            type="button"
          >
            <VaultTransformIcon isShowingBackFace={isShowingBackFace} />
          </button>
        ) : null}
      </div>
    </article>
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
            x{selectedQuantity}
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
          x{stackCount}
        </span>
      ) : null}
    </>
  );
}

export function VaultModuleSwitchButtons({
  isSeasonWorkspace = false,
  modules,
  onOpenModule
}: {
  isSeasonWorkspace?: boolean;
  modules: VaultModule[];
  onOpenModule: (module: VaultModule) => void;
}) {
  if (modules.length === 0) {
    return null;
  }

  return (
    <>
      {modules.map((module) => (
        <button
          className="button psl-vault-toolbar-button psl-vault-source-switch-button"
          key={module}
          onClick={() => onOpenModule(module)}
          type="button"
        >
          {module === "Search" ? (
            <Search aria-hidden="true" size={15} />
          ) : module === "Vault" ? (
            <Archive aria-hidden="true" size={15} />
          ) : (
            <WalletCards aria-hidden="true" size={15} />
          )}
          <span>{vaultModuleLabel(module, isSeasonWorkspace)}</span>
        </button>
      ))}
    </>
  );
}

export function VaultSelectionActions({
  allSelected,
  extraAction,
  onSelectAll,
  onSelectNone,
  selectAllLabel,
  selectNoneLabel
}: {
  allSelected: boolean;
  extraAction?: ReactNode;
  onSelectAll: () => void;
  onSelectNone: () => void;
  selectAllLabel: string;
  selectNoneLabel: string;
}) {
  return (
    <div className="psl-vault-selection-actions">
      <button
        aria-label={selectAllLabel}
        className="button psl-vault-toolbar-button psl-vault-selection-button"
        disabled={allSelected}
        onClick={onSelectAll}
        type="button"
      >
        <Check aria-hidden="true" size={14} />
        <span>All</span>
      </button>
      {extraAction}
      <button
        aria-label={selectNoneLabel}
        className="button psl-vault-toolbar-button psl-vault-selection-button"
        onClick={onSelectNone}
        type="button"
      >
        <X aria-hidden="true" size={14} />
        <span>None</span>
      </button>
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
  onToggleExpandedSetGroup: (groupName: string) => void;
  onToggleFilter: (filter: VaultFilterFacet) => void;
  onToggleManaColor: (symbol: string) => void;
  onToggleManaValue: (manaValue: string) => void;
  onToggleRarity: (rarity: string) => void;
  onToggleSetCode: (setCode: string) => void;
  onToggleSetGroup: (sets: VaultSetSearchItem[]) => void;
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
  setFilterAriaLabel?: string;
  setFilterItems: VaultSetFilterItem[];
  setFilterQuery: string;
  setListError?: string | null;
  setSearchAriaLabel?: string;
  totalManaSummaryOptionCount?: number;
}) {
  return (
    <>
      <div className="field psl-vault-search-field">
        <div className="control has-icons-left">
          <input
            aria-label={searchAriaLabel}
            className="input"
            id={searchInputId}
            onChange={(event) => onSearchQueryChange(event.target.value)}
            placeholder={searchPlaceholder}
            type="search"
            value={searchQuery}
          />
          <span className="icon is-left">
            <Search aria-hidden="true" size={16} />
          </span>
        </div>
      </div>

      <VaultFilterDropdown
        ariaLabel={setFilterAriaLabel}
        className="psl-vault-set-filter"
        isOpen={filterState === "set"}
        label="Set"
        onClose={() => onCloseFilter("set")}
        onToggle={() => onToggleFilter("set")}
        summary={filterSummary("All", selectedSetCodes.length)}
      >
        <ClearSelectedOption disabled={selectedSetCodes.length === 0} onClear={onClearSetCodes} />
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
          {setFilterItems.length > 0 ? (
            setFilterItems.map((item) =>
              item.kind === "group" ? (
                <SetFilterGroup
                  expanded={expandedSetGroups.includes(item.groupName)}
                  groupName={item.groupName}
                  key={item.groupName}
                  onToggleExpanded={() => onToggleExpandedSetGroup(item.groupName)}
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
        label="Mana"
        onClose={() => onCloseFilter("mana")}
        onToggle={() => onToggleFilter("mana")}
        summary={filterSummary("Any", selectedManaColors.length)}
      >
        <ClearSelectedOption disabled={selectedManaColors.length === 0} onClear={onClearManaColors} />
        <div className="psl-filter-option-list psl-vault-mana-filter-list">
          {manaOptions.length > 0 ? (
            manaOptions.map((manaColor) => (
              <label className="psl-filter-option psl-vault-mana-filter-option" key={manaColor.symbol}>
                <input
                  checked={selectedManaColors.includes(manaColor.symbol)}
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
        summary={filterSummary("Any", selectedRarities.length)}
      >
        <ClearSelectedOption disabled={selectedRarities.length === 0} onClear={onClearRarities} />
        <div className="psl-filter-option-list">
          {rarityOptions.length > 0 ? (
            rarityOptions.map((rarityOption) => (
              <label className="psl-filter-option" key={rarityOption.value}>
                <input
                  checked={selectedRarities.includes(rarityOption.value)}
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
        label="Total mana"
        onClose={() => onCloseFilter("totalMana")}
        onToggle={() => onToggleFilter("totalMana")}
        summary={filterSummary("Any", selectedManaValues.length, totalManaSummaryOptionCount, "All")}
      >
        <ClearSelectedOption disabled={selectedManaValues.length === 0} onClear={onClearManaValues} />
        <div className="psl-filter-option-list psl-mana-filter-list">
          {manaValueOptions.length > 0 ? (
            manaValueOptions.map((manaValue) => (
              <label className="psl-filter-option" key={manaValue}>
                <input
                  checked={selectedManaValues.includes(manaValue)}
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

      {searchAction ? (
        <div className="field psl-vault-search-action-field">
          <button
            className="button psl-vault-toolbar-button"
            disabled={searchAction.disabled}
            onClick={searchAction.onClick}
            type="button"
          >
            <Search aria-hidden="true" size={14} />
            <span>{searchAction.label}</span>
          </button>
        </div>
      ) : null}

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

      {resultControls}
    </>
  );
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

  return <img alt={card.name} className={className} draggable={false} loading="lazy" src={imageUrl} />;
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

export function VaultCardDetailModal({
  card,
  onClose
}: {
  card: VaultCardSummary;
  onClose: () => void;
}) {
  const displayName = cardDisplayName(card.name);
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const faceDetails = vaultCardFaceDetails(card, shownFaceIndex);
  const canFlip = vaultCardFaceImageUri(card, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;
  const typeTags = cardTypeTags(faceDetails.typeLine);
  const keywordTags = faceDetails.keywords;

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  return (
    <div className="modal is-active psl-vault-card-detail-modal">
      <button
        aria-label="Close card details"
        className="modal-background psl-modal-background-button psl-vault-card-modal-background"
        onClick={onClose}
        type="button"
      />
      <section
        aria-label={`${displayName} details`}
        aria-modal="true"
        className="modal-card psl-card-modal psl-vault-card-modal"
        role="dialog"
      >
        <button
          aria-label="Close card details"
          className="delete psl-card-modal-close psl-vault-card-modal-close"
          onClick={onClose}
          type="button"
        />
        <header className="modal-card-head psl-card-modal-head psl-vault-card-modal-head">
          <div className="psl-card-modal-title-row">
            <h2 className="modal-card-title">{displayName}</h2>
            <p className="subtitle is-6 psl-card-modal-set-line">
              {card.setName} ({card.setCode}) #{card.collectorNumber}
            </p>
          </div>
        </header>
        <div className="modal-card-body psl-card-modal-body psl-vault-card-modal-body">
          <div
            className={`psl-card-modal-image-frame${canFlip ? " psl-card-modal-image-frame-flippable" : ""}`}
          >
            <VaultCardImage card={card} className="psl-card-modal-image" faceIndex={shownFaceIndex} />
            {canFlip ? (
              <button
                aria-label={`${isShowingBackFace ? "Show front" : "Show back"} of ${card.name}`}
                aria-pressed={isShowingBackFace}
                className="psl-profile-edit-button psl-vault-transform-button psl-card-modal-flip-button"
                onClick={toggleFace}
                type="button"
              >
                <VaultTransformIcon isShowingBackFace={isShowingBackFace} />
              </button>
            ) : null}
          </div>
          <div className="content psl-card-modal-details">
            {faceDetails.oracleText ? (
              <div className="psl-card-modal-oracle">
                {oracleParagraphs(faceDetails.oracleText).map((paragraph, index) => (
                  <p className="psl-card-modal-oracle-paragraph" key={`${index}-${paragraph}`}>
                    {formatOracleParagraph(paragraph)}
                  </p>
                ))}
              </div>
            ) : null}
            {faceDetails.power || faceDetails.toughness ? (
              <p className="psl-card-modal-power">
                {faceDetails.power ?? "-"} / {faceDetails.toughness ?? "-"}
              </p>
            ) : null}
            <div className="psl-card-modal-tag-stack">
              <div className="tags psl-card-modal-metadata">
                {faceDetails.manaCost ? <ManaCost manaCost={faceDetails.manaCost} /> : null}
                {card.rarity ? <RarityTag rarity={card.rarity} /> : null}
                {card.finishes.map((finish) => (
                  <span className="tag is-success is-light" key={finish}>
                    {finish}
                  </span>
                ))}
              </div>
              {typeTags.length > 0 ? (
                <div className="tags psl-card-modal-type-tags">
                  {typeTags.map((typeTag) => (
                    <span className="tag psl-card-type-tag" key={typeTag}>
                      {typeTag}
                    </span>
                  ))}
                </div>
              ) : null}
              {keywordTags.length > 0 ? (
                <div className="tags psl-card-modal-keyword-tags">
                  {keywordTags.map((keywordTag) => (
                    <span className="tag psl-card-keyword-tag" key={keywordTag}>
                      {keywordTag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

export function VaultTransformIcon({ isShowingBackFace }: { isShowingBackFace: boolean }) {
  return (
    <MagicSymbol
      className="psl-vault-transform-symbol"
      symbolClass={isShowingBackFace ? "ms-untap" : "ms-tap"}
      variant="glyph"
    />
  );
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
  return (
    <span
      aria-label={manaSymbolLabel(symbol)}
      className={`psl-mana-symbol psl-mana-symbol-${manaSymbolClassName(symbol)}`}
      title={manaSymbolLabel(symbol)}
    >
      {symbol}
    </span>
  );
}

export function RarityTag({ rarity }: { rarity: string }) {
  return <span className={`tag psl-rarity-tag psl-rarity-tag-${rarityClassName(rarity)}`}>{rarity}</span>;
}

export function ClearSelectedOption({ disabled, onClear }: { disabled: boolean; onClear: () => void }) {
  return (
    <button
      className="button psl-filter-clear-option"
      disabled={disabled}
      onClick={onClear}
      type="button"
    >
      Clear selected
    </button>
  );
}

export function VaultFilterDropdown({
  ariaLabel,
  children,
  className = "",
  isOpen,
  label,
  onClose,
  onToggle,
  summary
}: {
  ariaLabel?: string;
  children: ReactNode;
  className?: string;
  isOpen: boolean;
  label: string;
  onClose: () => void;
  onToggle: () => void;
  summary: string;
}) {
  const closeTimerRef = useRef<number | null>(null);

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
      className={`field psl-filter-dropdown ${className}`.trim()}
      onMouseEnter={clearCloseTimer}
      onMouseLeave={scheduleClose}
      onPointerEnter={clearCloseTimer}
      onPointerLeave={scheduleClose}
    >
      <span className="label">{label}</span>
      <button
        aria-expanded={isOpen}
        aria-label={ariaLabel ?? label}
        className="button psl-filter-dropdown-trigger"
        onClick={() => {
          clearCloseTimer();
          onToggle();
        }}
        type="button"
      >
        <span>{summary}</span>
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
  const ExpandIcon = expanded ? ChevronDown : ChevronRight;

  return (
    <div className="psl-set-filter-group">
      <div className="psl-set-filter-group-header">
        <label className="psl-filter-option psl-set-filter-group-option">
          <input checked={groupIsSelected} onChange={onToggleGroup} type="checkbox" />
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
      <input checked={selected} onChange={onToggle} type="checkbox" />
      <span>
        {set.name} ({set.code.toUpperCase()})
      </span>
    </label>
  );
}

export function SourceResultControls({
  currentPage,
  firstPageLabel = "First source page",
  lastPageLabel = "Last source page",
  nextPageLabel = "Next source page",
  onOrderChange,
  onPageChange,
  onPageSizeChange,
  order,
  orderAriaLabel = "Order source cards",
  pageNavLabel = "Vault source pages",
  pageSelectAriaLabel = "Vault source page",
  pageSize,
  pageSizeAriaLabel = "Cards per page",
  previousPageLabel = "Previous source page",
  rangeText,
  totalCardCountText,
  totalPages
}: {
  currentPage: number;
  firstPageLabel?: string;
  lastPageLabel?: string;
  nextPageLabel?: string;
  onOrderChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  order: VaultCardOrder;
  orderAriaLabel?: string;
  pageNavLabel?: string;
  pageSelectAriaLabel?: string;
  pageSize: number;
  pageSizeAriaLabel?: string;
  previousPageLabel?: string;
  rangeText: string;
  totalCardCountText?: string;
  totalPages: number;
}) {
  return (
    <div className="psl-vault-source-result-controls">
      <div className="psl-vault-source-control-side psl-vault-source-control-left">
        <label className="psl-vault-inline-select-label">
          <span>Display</span>
          <select
            aria-label={pageSizeAriaLabel}
            className="select psl-vault-inline-select psl-vault-page-size-select"
            onChange={onPageSizeChange}
            style={{ width: vaultNumericSelectWidth(VAULT_PAGE_SIZE_OPTIONS[VAULT_PAGE_SIZE_OPTIONS.length - 1]) }}
            value={pageSize}
          >
            {VAULT_PAGE_SIZE_OPTIONS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
          <span>cards</span>
        </label>
        <span className="psl-vault-source-range">{rangeText}</span>
        {totalCardCountText ? <span className="psl-vault-source-total">{totalCardCountText}</span> : null}
      </div>

      <nav aria-label={pageNavLabel} className="psl-vault-source-pagination">
        <button
          aria-label={firstPageLabel}
          className="button psl-vault-page-button"
          disabled={currentPage <= 1}
          onClick={() => onPageChange(1)}
          type="button"
        >
          &lt;&lt;
        </button>
        <button
          aria-label={previousPageLabel}
          className="button psl-vault-page-button"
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
            style={{ width: vaultNumericSelectWidth(totalPages) }}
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
          className="button psl-vault-page-button"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(currentPage + 1)}
          type="button"
        >
          &gt;
        </button>
        <button
          aria-label={lastPageLabel}
          className="button psl-vault-page-button"
          disabled={currentPage >= totalPages}
          onClick={() => onPageChange(totalPages)}
          type="button"
        >
          &gt;&gt;
        </button>
      </nav>

      <div className="psl-vault-source-control-side psl-vault-source-control-right">
        <label className="psl-vault-inline-select-label psl-vault-order-control">
          <span>Order by</span>
          <select
            aria-label={orderAriaLabel}
            className="select psl-vault-inline-select psl-vault-order-select"
            onChange={onOrderChange}
            value={order}
          >
            {VAULT_CARD_ORDER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

export interface VaultCardFaceDetails {
  colors: string[];
  keywords: string[];
  manaCost: string | null;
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
  const face = vaultCardFaceImageUris(card)[faceIndex];
  const fallbackToCard = faceIndex === 0;

  return {
    colors: faceStringArray(face, "colors") ?? (fallbackToCard ? card.colors : []),
    keywords: faceStringArray(face, "keywords") ?? (fallbackToCard ? card.keywords : []),
    manaCost: faceString(face, "mana_cost") ?? (fallbackToCard ? card.manaCost : null),
    oracleText: faceString(face, "oracle_text") ?? (fallbackToCard ? card.oracleText : null),
    power: faceString(face, "power") ?? (fallbackToCard ? card.power : null),
    toughness: faceString(face, "toughness") ?? (fallbackToCard ? card.toughness : null),
    typeLine: faceString(face, "type_line") ?? (fallbackToCard ? card.typeLine : null)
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

export function vaultSetFromSearchItem(set: SetSearchItem): VaultSetSearchItem {
  return {
    code: set.code.toUpperCase(),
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
    setName: card.set.name,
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

export function orderVaultCards<TCard extends VaultCardSummary>(cards: TCard[], order: VaultCardOrder): TCard[] {
  return [...cards].sort((firstCard, secondCard) => compareVaultCards(firstCard, secondCard, order));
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

export function orderDeckCardStacks(deckCardStacks: DeckCardStack[], order: VaultCardOrder): DeckCardStack[] {
  return [...deckCardStacks].sort((firstDeckCardStack, secondDeckCardStack) =>
    compareVaultCards(firstDeckCardStack.card, secondDeckCardStack.card, order)
  );
}

export function deckCardTotal(deckCards: DeckCard[]): number {
  return deckCards.length;
}

export function vaultDeckTotalCardCount(deck: VaultDeck): number {
  if (deck.isLoaded) {
    return deckCardTotal(deck.cards);
  }

  return deck.cardCount + deck.cards.length;
}

export function totalCardCountLabel(totalCardCount: number): string {
  return `${totalCardCount} total card${totalCardCount === 1 ? "" : "s"}`;
}

export function deckCardSummaryFromVaultCard(card: VaultCardSummary): DeckCardSummary {
  return {
    id: card.cardId,
    name: card.name,
    set: {
      code: card.setCode.toLowerCase(),
      id: `deck-set-${card.setCode.toLowerCase()}`,
      name: card.setName,
      releasedAt: null
    },
    collectorNumber: card.collectorNumber,
    rarity: card.rarity.toLowerCase(),
    manaCost: card.manaCost || null,
    cmc: Number.isFinite(Number.parseInt(card.manaValue, 10))
      ? Number.parseInt(card.manaValue, 10)
      : null,
    typeLine: card.typeLine || null,
    oracleText: card.oracleText,
    imageUris: card.imageUris
  };
}

export function vaultCardFromDeckCardSummary(card: DeckCardSummary): VaultCardSummary {
  return {
    cardId: card.id,
    collectorNumber: card.collectorNumber,
    colors: colorsFromManaCost(card.manaCost),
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
    setName: card.set.name,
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

export function buildOwnedQuantityByCardIdMap(cards: OwnedVaultCard[]): Map<string, number> {
  const quantities = new Map<string, number>();
  for (const card of cards) {
    quantities.set(card.cardId, card.quantity);
  }
  return quantities;
}

export function mergeProfileDeckSummaries(currentDecks: VaultDeck[], summaries: ProfileDeckSummary[]): VaultDeck[] {
  const mergedDecks = summaries.map((summary) => {
    const existingDeck = currentDecks.find((deck) => deck.deckId === summary.id);
    return {
      ...profileVaultDeckFromSummary(summary),
      cards: existingDeck ? cloneDeckCards(existingDeck.cards) : [],
      savedCards: existingDeck ? cloneDeckCards(existingDeck.savedCards) : [],
      isLoaded: existingDeck?.isLoaded ?? false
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
      isLoaded: existingDeck?.isLoaded ?? false
    };
  });
  const mergedDeckIds = new Set(mergedDecks.map((deck) => deck.deckId));
  return [...mergedDecks, ...currentDecks.filter((deck) => !mergedDeckIds.has(deck.deckId))];
}

export function profileVaultDeckFromSummary(summary: ProfileDeckSummary): VaultDeck {
  return {
    cards: [],
    cardCount: summary.cardCount,
    colorIdentity: summary.colorIdentity,
    deckId: summary.id,
    deckSize: summary.minimumLegalCardCount,
    isLoaded: false,
    maxCopiesPerCard: null,
    name: summary.name,
    ownerUserId: null,
    representativeCard: summary.representativeCard,
    savedCards: [],
    updatedAt: summary.updatedAt
  };
}

export function profileVaultDeckFromDetail(currentDeck: VaultDeck, detail: ProfileDeckDetail): VaultDeck {
  const cards = profileDeckDraftFromDetail(detail).map(deckCardFromDraftCard);
  return {
    ...currentDeck,
    cards: cloneDeckCards(cards),
    cardCount: detail.cardCount,
    colorIdentity: detail.colorIdentity,
    deckSize: detail.minimumLegalCardCount,
    isLoaded: true,
    name: detail.name,
    representativeCard: detail.representativeCard,
    savedCards: cloneDeckCards(cards),
    updatedAt: detail.updatedAt
  };
}

export function seasonVaultDeckFromSummary(summary: SeasonDeckSummary): VaultDeck {
  return {
    cards: [],
    cardCount: summary.cardCount,
    colorIdentity: summary.colorIdentity,
    deckId: summary.id,
    deckSize: summary.minimumLegalCardCount,
    isLoaded: false,
    maxCopiesPerCard: summary.maxCopiesPerCard,
    name: summary.name,
    ownerUserId: summary.ownerUserId,
    representativeCard: summary.representativeCard,
    savedCards: [],
    updatedAt: summary.updatedAt
  };
}

export function seasonVaultDeckFromDetail(currentDeck: VaultDeck, detail: SeasonDeckDetail): VaultDeck {
  const cards = seasonDeckDraftFromDetail(detail).map(deckCardFromDraftCard);
  return {
    ...currentDeck,
    cards: cloneDeckCards(cards),
    cardCount: detail.cardCount,
    colorIdentity: detail.colorIdentity,
    deckSize: detail.minimumLegalCardCount,
    isLoaded: true,
    maxCopiesPerCard: detail.maxCopiesPerCard,
    name: detail.name,
    ownerUserId: detail.ownerUserId,
    representativeCard: detail.representativeCard,
    savedCards: cloneDeckCards(cards),
    updatedAt: detail.updatedAt
  };
}

export function addCardsToOwnedVault(ownedCards: OwnedVaultCard[], cardsToAdd: VaultCardSummary[]): OwnedVaultCard[] {
  const nextOwnedCards = [...ownedCards];
  for (const card of cardsToAdd) {
    const existingIndex = nextOwnedCards.findIndex((ownedCard) => ownedCard.cardId === card.cardId);
    if (existingIndex >= 0) {
      const existingOwnedCard = nextOwnedCards[existingIndex];
      nextOwnedCards[existingIndex] = {
        ...existingOwnedCard,
        personalQuantity: existingOwnedCard.personalQuantity + 1,
        quantity: existingOwnedCard.quantity + 1
      };
      continue;
    }

    nextOwnedCards.push(createOwnedVaultCard(card));
  }

  return nextOwnedCards;
}

export function createOwnedVaultCard(card: VaultCardSummary): OwnedVaultCard {
  return {
    ...card,
    ownershipId: `draft-${card.cardId}`,
    personalQuantity: 1,
    seasonFloorQuantity: 0,
    quantity: 1
  };
}

export function ownedVaultCardFromProfileVaultEntry(entry: ProfileVaultEntry): OwnedVaultCard {
  return {
    cardId: entry.card.id,
    collectorNumber: entry.card.collectorNumber,
    colors: colorsFromManaCost(entry.card.manaCost),
    finishes: [],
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
    quantity: entry.totalQuantity,
    rarity: entry.card.rarity ? formatDisplayLabel(entry.card.rarity) : "Unknown",
    seasonFloorQuantity: entry.seasonFloorQuantity,
    setCode: entry.card.set.code.toUpperCase(),
    setName: entry.card.set.name,
    toughness: null,
    typeLine: entry.card.typeLine ?? ""
  };
}

export function ownedVaultCardFromSeasonCardPoolEntry(entry: CardPoolEntry): OwnedVaultCard {
  return {
    cardId: entry.card.id,
    collectorNumber: entry.card.collectorNumber,
    colors: colorsFromManaCost(entry.card.manaCost),
    finishes: [formatDisplayLabel(entry.finish)],
    imageUris: entry.card.imageUris,
    keywords: [],
    layout: null,
    manaCost: entry.card.manaCost ?? "",
    manaValue: entry.card.cmc ?? "",
    name: entry.card.name,
    oracleText: entry.card.oracleText,
    ownershipId: entry.id,
    personalQuantity: entry.quantity,
    power: null,
    quantity: entry.quantity,
    rarity: entry.card.rarity ? formatDisplayLabel(entry.card.rarity) : "Unknown",
    seasonFloorQuantity: 0,
    setCode: entry.card.set.code.toUpperCase(),
    setName: entry.card.set.name,
    toughness: null,
    typeLine: entry.card.typeLine ?? ""
  };
}

export async function loadAllSeasonVaultEntries(seasonId: string, ownerUserId: string): Promise<CardPoolEntry[]> {
  const allEntries: CardPoolEntry[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const pool = await loadCardPool({ limit: 200, offset, ownerUserId, seasonId });
    allEntries.push(...pool.items);
    hasMore = pool.pagination.hasMore;
    offset += pool.pagination.limit;
  }

  return allEntries;
}

export function colorsFromManaCost(manaCost: string | null): string[] {
  if (!manaCost) {
    return [];
  }

  return ["W", "U", "B", "R", "G"].filter((symbol) => manaCost.includes(`{${symbol}}`));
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
  requestedPage: number
): {
  currentPage: number;
  endIndex: number;
  rangeText: string;
  startIndex: number;
  totalPages: number;
} {
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const currentPage = Math.min(totalPages, Math.max(1, requestedPage));
  const startIndex = totalCount === 0 ? 0 : (currentPage - 1) * pageSize;
  const endIndex = Math.min(startIndex + pageSize, totalCount);
  const range = totalCount === 0 ? "0" : startIndex + 1 === endIndex ? String(endIndex) : `${startIndex + 1}-${endIndex}`;

  return {
    currentPage,
    endIndex,
    rangeText: `${range} out of ${totalCount} card${totalCount === 1 ? "" : "s"}`,
    startIndex,
    totalPages
  };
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
        ? String(endIndex)
        : `${startIndex + 1}-${endIndex}`;

  return {
    currentPage,
    endIndex,
    rangeText: `${range} out of ${totalCount} card${totalCount === 1 ? "" : "s"}`,
    startIndex,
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

export function deckCardSelectionKey(deckId: string, stackKey: string): string {
  return `deck:${deckId}:${stackKey}`;
}

export function filterSetsForQuery(sets: VaultSetSearchItem[], query: string): VaultSetSearchItem[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return sets;
  }

  const setNames = new Set(sets.map((set) => set.name));
  return sets.filter((set) =>
    [set.name, set.code, setGroupName(set.name, setNames)].some((value) =>
      value.toLowerCase().includes(normalizedQuery)
    )
  );
}

export function groupSetFilterItems(sets: VaultSetSearchItem[]): VaultSetFilterItem[] {
  const setNames = new Set(sets.map((set) => set.name));
  const setsByGroup = new Map<string, VaultSetSearchItem[]>();
  for (const set of sets) {
    const groupName = setGroupName(set.name, setNames);
    setsByGroup.set(groupName, [...(setsByGroup.get(groupName) ?? []), set]);
  }

  const emittedGroups = new Set<string>();
  const items: VaultSetFilterItem[] = [];
  for (const set of sets) {
    const groupName = setGroupName(set.name, setNames);
    const groupedSets = setsByGroup.get(groupName) ?? [set];
    if (groupedSets.length > 1) {
      if (!emittedGroups.has(groupName)) {
        items.push({ groupName, kind: "group", sets: groupedSets });
        emittedGroups.add(groupName);
      }
      continue;
    }

    items.push({ kind: "set", set });
  }

  return items;
}

export function setGroupName(name: string, setNames: Set<string>): string {
  const separatorIndex = name.indexOf(":");
  if (separatorIndex <= 0) {
    for (const suffix of VAULT_SET_GROUP_SUFFIXES) {
      if (name.endsWith(suffix)) {
        const baseName = name.slice(0, -suffix.length).trim();
        if (setNames.has(baseName)) {
          return baseName;
        }
      }
    }

    return name;
  }

  return name.slice(0, separatorIndex).trim();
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

export function imageUri(imageUris: Record<string, unknown>, key: string): string | null {
  const value = imageUris[key];
  return typeof value === "string" ? value : null;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
