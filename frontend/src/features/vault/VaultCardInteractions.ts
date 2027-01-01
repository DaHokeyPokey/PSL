import type {
  Dispatch,
  DragEvent,
  MouseEvent,
  MutableRefObject,
  SetStateAction
} from "react";

import { ApiClientError } from "../../api/client";
import type { ConfirmActionRequest } from "../../components/useConfirmAction";
import { loadProfileVault, saveProfileVault, type ProfileVaultDetail } from "../../api/profile";
import {
  addCardsToOwnedVault,
  deckCardStackKey,
  ownedVaultCardFromProfileVaultEntry,
  removeOneDeckCardPerStack,
  safeVaultPersistenceError,
  setSourceCardDragImage,
  sourceCardSelectionKey,
  vaultCardSelectionKey,
  vaultCardSelectionLimit
} from "./VaultCardPresentation";
import {
  countedCardChanges,
  normalizeSelectedCardQuantity,
  profileVaultSaveItems,
  removeQuantityKeys,
  repeatSelectedCard,
  updateSelectionIds
} from "./vaultDeckBuilderState";
import type {
  OwnedVaultCard,
  VaultCardFilters,
  VaultCardSummary,
  VaultDeck,
  VaultModule,
  VaultPane
} from "./vaultDeckBuilderTypes";

type StateSetter<T> = Dispatch<SetStateAction<T>>;

const STALE_VAULT_NOTICE =
  "Your Vault changed since this page loaded it. It has been reloaded; please make your change again.";
const STALE_VAULT_RELOAD_FAILED = "Your Vault changed since this page loaded it, and we could not reload it. Try again.";

function deckStackKeys(selectionIds: string[]): string[] {
  return selectionIds
    .map((selectionId) => selectionId.match(/^deck:[^:]+:(.+)$/)?.[1] ?? null)
    .filter((stackKey): stackKey is string => stackKey !== null);
}

// Names the running seasons whose pools keep the copies Delete could not remove.
function heldCopiesNotice(deletedCards: OwnedVaultCard[]): string | null {
  const heldCopies = deletedCards.reduce((total, ownedCard) => total + ownedCard.seasonFloorQuantity, 0);
  if (heldCopies === 0) {
    return null;
  }
  const seasonNames = [
    ...new Set(deletedCards.flatMap((ownedCard) => ownedCard.seasonHolds.map((hold) => hold.seasonName)))
  ];
  const list = (items: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(items);
  const holders = seasonNames.length > 0 ? list(seasonNames) : null;
  // Held copies keep their Season Pool finish (#577), so the notice names each finish.
  const finishCopies = (["nonfoil", "foil", "etched"] as const).flatMap((finish) => {
    const copies = deletedCards
      .filter((ownedCard) => ownedCard.finish === finish)
      .reduce((total, ownedCard) => total + ownedCard.seasonFloorQuantity, 0);
    return copies > 0 ? [`${copies} ${finish} ${copies === 1 ? "copy" : "copies"}`] : [];
  });
  return heldCopies === 1
    ? `${list(finishCopies)} is held by ${holders ?? "a season pool"} and was not removed.`
    : `${list(finishCopies)} are held by ${holders ?? "season pools"} and were not removed.`;
}
type SourceModule = Extract<VaultModule, "Search" | "Vault">;
type SourcePointerDragStart = { ids: string[]; module: SourceModule; x: number; y: number };
type DeckPointerDragStart = { ids: string[]; x: number; y: number };

export interface VaultCardInteractionModel {
  activeDeck: VaultDeck | null;
  activeDeckDropTargetId: string | null;
  activeVaultDropTargetPane: VaultPane | null;
  isSeasonWorkspace: boolean;
  ownedCards: OwnedVaultCard[];
  paginatedSearchCards: VaultCardSummary[];
  searchSelectedCardIds: string[];
  searchSelectedCardQuantities: Record<string, number>;
  vaultSelectedCardIds: string[];
  vaultSelectedCardQuantities: Record<string, number>;
  deckSelectedCardIds: string[];
  deckSelectedCardQuantities: Record<string, number>;
  sourceDragSelectionIds: string[];
  sourceDropModule: SourceModule | null;
  sourceDropTargetIsAvailable: boolean;
  vaultDropTargetIsAvailable: boolean;
  sourceDragSelectionIdsRef: MutableRefObject<string[]>;
  sourceDragModuleRef: MutableRefObject<SourceModule | null>;
  sourceDropHandledRef: MutableRefObject<boolean>;
  sourceDragFinishedRef: MutableRefObject<boolean>;
  sourcePointerDragStartRef: MutableRefObject<SourcePointerDragStart | null>;
  deckDragSelectionIdsRef: MutableRefObject<string[]>;
  deckDragFinishedRef: MutableRefObject<boolean>;
  deckPointerDragStartRef: MutableRefObject<DeckPointerDragStart | null>;
  visibleSearchSelectionIds: string[];
  visibleVaultSelectionIds: string[];
  visibleDeckSelectionIds: string[];
  currentVaultFilters: VaultCardFilters;
  submittedVaultFilters: VaultCardFilters;
  setSearchSelectedCardIds: StateSetter<string[]>;
  setSearchSelectedCardQuantities: StateSetter<Record<string, number>>;
  setVaultSelectedCardIds: StateSetter<string[]>;
  setVaultSelectedCardQuantities: StateSetter<Record<string, number>>;
  setDeckSelectedCardIds: StateSetter<string[]>;
  setDeckSelectedCardQuantities: StateSetter<Record<string, number>>;
  setDeckDragSelectionIds: StateSetter<string[]>;
  setSourceDragSelectionIds: StateSetter<string[]>;
  setSourceDragModule: StateSetter<SourceModule | null>;
  setOwnedCards: StateSetter<OwnedVaultCard[]>;
  setSavedOwnedCards: StateSetter<OwnedVaultCard[]>;
  savedVaultVersion: string | null;
  setSavedVaultVersion: StateSetter<string | null>;
  // Bumped by every save taken in, so a Vault load sent before it is dropped.
  vaultWriteRef: MutableRefObject<number>;
  isWorkspaceVaultLoaded: boolean;
  setIsWorkspaceVaultLoaded: StateSetter<boolean>;
  setDecks: StateSetter<VaultDeck[]>;
  // Adds cards to a deck at once, or once its detail loads (#440).
  addCardsToDeck: (deckId: string, cards: VaultCardSummary[]) => void;
  // Throws the reason a deck can't change now, as a removal's confirm step runs (#914).
  refuseLockedDeckChange: () => void;
  setSubmittedVaultFilters: StateSetter<VaultCardFilters>;
  setProfileVaultError: StateSetter<string | null>;
  setVaultNotice: StateSetter<string | null>;
  setIsSavingProfileVault: StateSetter<boolean>;
  setVaultPage: StateSetter<number>;
  confirmAction: (request: ConfirmActionRequest) => void;
  setPaneModule: (pane: VaultPane, nextModule: VaultModule | null) => void;
  paneModule: (pane: VaultPane) => VaultModule | null;
  setActiveDeckDropTargetId: StateSetter<string | null>;
  setActiveVaultDropTargetPane: StateSetter<VaultPane | null>;
}

export function createVaultCardInteractions(model: VaultCardInteractionModel) {
  const { activeDeck, activeDeckDropTargetId, activeVaultDropTargetPane, isSeasonWorkspace, ownedCards, paginatedSearchCards, searchSelectedCardIds, searchSelectedCardQuantities, setSearchSelectedCardIds, setSearchSelectedCardQuantities, vaultSelectedCardIds, vaultSelectedCardQuantities, setVaultSelectedCardIds, setVaultSelectedCardQuantities, deckSelectedCardIds, deckSelectedCardQuantities, setDeckSelectedCardIds, setDeckSelectedCardQuantities, setDeckDragSelectionIds, sourceDragSelectionIds, setSourceDragSelectionIds, setSourceDragModule, setActiveDeckDropTargetId, setActiveVaultDropTargetPane, sourceDragSelectionIdsRef, sourceDragModuleRef, sourceDropHandledRef, sourceDragFinishedRef, sourcePointerDragStartRef, deckDragSelectionIdsRef, deckDragFinishedRef, deckPointerDragStartRef, sourceDropModule, sourceDropTargetIsAvailable, vaultDropTargetIsAvailable, visibleSearchSelectionIds, visibleVaultSelectionIds, visibleDeckSelectionIds, currentVaultFilters, submittedVaultFilters, setSubmittedVaultFilters, setOwnedCards, setSavedOwnedCards, savedVaultVersion, setSavedVaultVersion, vaultWriteRef, isWorkspaceVaultLoaded, setIsWorkspaceVaultLoaded, setProfileVaultError, setVaultNotice, setIsSavingProfileVault, setVaultPage, confirmAction, setDecks, addCardsToDeck, setPaneModule, paneModule } = model;

function toggleSearchCardSelection(selectionId: string, isSelected: boolean) {
    setSearchSelectedCardIds((currentSelectionIds) =>
      updateSelectionIds(currentSelectionIds, selectionId, isSelected)
    );
  }

  function toggleVaultCardSelection(selectionId: string, isSelected: boolean) {
    setVaultSelectedCardIds((currentSelectionIds) =>
      updateSelectionIds(currentSelectionIds, selectionId, isSelected)
    );
  }

  function toggleDeckCardSelection(selectionId: string, isSelected: boolean) {
    setDeckSelectedCardIds((currentSelectionIds) =>
      updateSelectionIds(currentSelectionIds, selectionId, isSelected)
    );
  }

  // How many copies of a selected card its tile's stepper picked; deck tiles have one too (AID-669).
  function selectedSourceCardQuantity(module: VaultModule, selectionId: string, maxQuantity?: number): number {
    const selectedCardQuantities =
      module === "Search"
        ? searchSelectedCardQuantities
        : module === "Vault"
          ? vaultSelectedCardQuantities
          : deckSelectedCardQuantities;
    return normalizeSelectedCardQuantity(selectedCardQuantities[selectionId], maxQuantity);
  }

  function adjustSourceCardQuantity(module: VaultModule, selectionId: string, delta: number, maxQuantity?: number) {
    const [setSelectedCardIds, setSelectedCardQuantities] =
      module === "Search"
        ? [setSearchSelectedCardIds, setSearchSelectedCardQuantities]
        : module === "Vault"
          ? [setVaultSelectedCardIds, setVaultSelectedCardQuantities]
          : [setDeckSelectedCardIds, setDeckSelectedCardQuantities];
    const currentQuantity = selectedSourceCardQuantity(module, selectionId, maxQuantity);
    if (delta < 0 && currentQuantity <= 1) {
      setSelectedCardIds((currentSelectionIds) =>
        currentSelectionIds.filter((currentSelectionId) => currentSelectionId !== selectionId)
      );
      return;
    }

    const nextQuantity = normalizeSelectedCardQuantity(currentQuantity + delta, maxQuantity);
    setSelectedCardQuantities((currentQuantities) => ({
      ...currentQuantities,
      [selectionId]: nextQuantity
    }));
  }

  // Each stack's key once per copy its stepper picked; a stack dragged without being selected gives one (AID-669).
  function selectedDeckStackKeys(selectionIds: string[]): string[] {
    return selectionIds.flatMap((selectionId) =>
      deckStackKeys([selectionId]).flatMap((stackKey) =>
        Array.from({ length: selectedSourceCardQuantity("Deck", selectionId) }, () => stackKey)
      )
    );
  }

  function deleteVaultCards(ownershipIds: string[]) {
    const ownershipIdSet = new Set(ownershipIds);
    setVaultNotice(
      heldCopiesNotice(ownedCards.filter((ownedCard) => ownershipIdSet.has(ownedCard.ownershipId)))
    );
    setOwnedCards((currentOwnedCards) =>
      currentOwnedCards.flatMap((ownedCard) => {
        if (!ownershipIdSet.has(ownedCard.ownershipId)) {
          return [ownedCard];
        }

        const nextTotalQuantity = ownedCard.seasonFloorQuantity;
        if (nextTotalQuantity <= 0) {
          return [];
        }

        return [
          {
            ...ownedCard,
            personalQuantity: 0,
            quantity: nextTotalQuantity
          }
        ];
      })
    );
    setVaultSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((selectionId) => !ownershipIdSet.has(selectionId.replace(/^vault:/, "")))
    );
  }

  function subtractVaultSourceCards(selectionIds: string[]) {
    // The Season Pool is read-only: a drag from it that misses a season deck changes nothing.
    if (isSeasonWorkspace) {
      return;
    }
    const removalByOwnershipId = new Map(
      selectionIds.map((selectionId) => [
        selectionId.replace(/^vault:/, ""),
        selectedSourceCardQuantity("Vault", selectionId)
      ])
    );
    if (removalByOwnershipId.size === 0) {
      return;
    }

    setOwnedCards((currentOwnedCards) =>
      currentOwnedCards.flatMap((ownedCard) => {
        const removalQuantity = removalByOwnershipId.get(ownedCard.ownershipId) ?? 0;
        if (removalQuantity <= 0) {
          return [ownedCard];
        }

        const nextPersonalQuantity = Math.max(0, ownedCard.personalQuantity - removalQuantity);
        const nextTotalQuantity = ownedCard.seasonFloorQuantity + nextPersonalQuantity;
        if (nextTotalQuantity <= 0) {
          return [];
        }

        return [
          {
            ...ownedCard,
            personalQuantity: nextPersonalQuantity,
            quantity: nextTotalQuantity
          }
        ];
      })
    );
    setVaultSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((selectionId) => !selectionIds.includes(selectionId))
    );
    setVaultSelectedCardQuantities((currentQuantities) => removeQuantityKeys(currentQuantities, selectionIds));
    setSubmittedVaultFilters({ ...currentVaultFilters });
    setVaultPage(1);
  }

  // With sent (the cards a save sent), cards changed while it ran stay as unsaved changes.
  function takeSavedVault(vault: ProfileVaultDetail, sent?: OwnedVaultCard[]) {
    vaultWriteRef.current += 1;
    const nextOwnedCards = vault.items.map(ownedVaultCardFromProfileVaultEntry);
    setSavedOwnedCards(nextOwnedCards);
    setOwnedCards((currentOwnedCards) =>
      sent === undefined || currentOwnedCards === sent ? nextOwnedCards : currentOwnedCards
    );
    setSavedVaultVersion(vault.version);
    setIsWorkspaceVaultLoaded(true);
    setVaultSelectedCardIds([]);
    setSubmittedVaultFilters({ ...submittedVaultFilters });
  }

  // Throws the error for the Save Vault confirm step to show, also when a stale Vault could not be reloaded:
  // the edits stay for a retry. Null when the Vault was stale and reloaded (#361).
  async function handleSaveVault(): Promise<null | void> {
    const sentOwnedCards = ownedCards;
    setIsSavingProfileVault(true);
    setProfileVaultError(null);
    try {
      takeSavedVault(
        await saveProfileVault(profileVaultSaveItems(sentOwnedCards), savedVaultVersion),
        sentOwnedCards
      );
    } catch (caught) {
      if (!(caught instanceof ApiClientError && caught.code === "profile_vault_stale")) {
        throw new Error(safeVaultPersistenceError(caught, "We could not save your Vault."));
      }
      // The Vault changed since this page loaded it (a season ended, intake, another tab's
      // save); the server refused the whole save, so start over from what it holds now.
      try {
        takeSavedVault(await loadProfileVault());
      } catch {
        throw new Error(STALE_VAULT_RELOAD_FAILED);
      }
      setVaultNotice(STALE_VAULT_NOTICE);
      return null;
    } finally {
      setIsSavingProfileVault(false);
    }
  }

  function deleteDeckCardStack(deckId: string, stackKey: string, selectionId: string) {
    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.deckId === deckId
          ? {
              ...deck,
              cards: deck.cards.filter((deckCard) => deckCardStackKey(deckCard.card) !== stackKey)
            }
          : deck
      )
    );
    setDeckSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((currentSelectionId) => currentSelectionId !== selectionId)
    );
  }

  function subtractDeckCardStacks(selectionIds: string[]) {
    if (!activeDeck) {
      return;
    }

    const stackKeys = selectedDeckStackKeys(selectionIds);
    if (stackKeys.length === 0) {
      return;
    }

    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.deckId === activeDeck.deckId
          ? {
              ...deck,
              cards: removeOneDeckCardPerStack(deck.cards, stackKeys)
            }
          : deck
      )
    );
    setDeckSelectedCardIds((currentSelectionIds) =>
      currentSelectionIds.filter((selectionId) => !selectionIds.includes(selectionId))
    );
  }

  function deleteSelectedDeckCardStacks() {
    if (!activeDeck) {
      return;
    }

    const selectedStackKeys = new Set(deckStackKeys(deckSelectedCardIds));

    if (selectedStackKeys.size === 0) {
      return;
    }

    setDecks((currentDecks) =>
      currentDecks.map((deck) =>
        deck.deckId === activeDeck.deckId
          ? {
              ...deck,
              cards: deck.cards.filter(
                (deckCard) => !selectedStackKeys.has(deckCardStackKey(deckCard.card))
              )
            }
          : deck
      )
    );
    setDeckSelectedCardIds([]);
  }

  // The confirm steps for draft removals (#361): nothing changes until confirmed, the message counts
  // only the copies removed, and nothing is sent until the matching Save.
  function vaultRemovedMessage(copies: number): string | null {
    return copies > 0 ? `${countedCardChanges([[copies, "removed"]])} Save Vault to keep this.` : null;
  }

  function deckRemovedMessage(copies: number): string {
    return `${countedCardChanges([[copies, `removed from ${activeDeck?.name ?? "this deck"}`]])} Save Deck to keep this.`;
  }

  function cardsLabel(copies: number): string {
    return copies === 1 ? "1 card" : `${copies} cards`;
  }

  function confirmDeleteVaultCards(ownershipIds: string[]) {
    const ownershipIdSet = new Set(ownershipIds);
    const cards = ownedCards.filter((ownedCard) => ownershipIdSet.has(ownedCard.ownershipId));
    if (cards.length === 0) {
      return;
    }
    const removed = vaultRemovedMessage(cards.reduce((total, ownedCard) => total + ownedCard.personalQuantity, 0));
    const single = cards.length === 1 ? cards[0] : null;
    confirmAction({
      confirmLabel: single ? "Delete card" : `Delete ${cards.length} cards`,
      danger: true,
      message: single ? `Remove ${single.name} from your Vault?` : `Delete ${cards.length} selected cards from your Vault?`,
      run: () => {
        deleteVaultCards(ownershipIds);
        return removed;
      },
      title: single ? "Delete card" : "Delete cards"
    });
  }

  function confirmDeleteVaultCard(ownershipId: string) {
    confirmDeleteVaultCards([ownershipId]);
  }

  function confirmDeleteSelectedVaultCards() {
    confirmDeleteVaultCards(vaultSelectedCardIds.map((selectionId) => selectionId.replace(/^vault:/, "")));
  }

  function confirmSubtractVaultSourceCards(selectionIds: string[]) {
    const copies = isSeasonWorkspace
      ? 0
      : selectionIds.reduce((total, selectionId) => {
          const ownedCard = ownedCards.find((card) => card.ownershipId === selectionId.replace(/^vault:/, ""));
          return total + Math.min(ownedCard?.personalQuantity ?? 0, selectedSourceCardQuantity("Vault", selectionId));
        }, 0);
    if (copies === 0) {
      subtractVaultSourceCards(selectionIds);
      return;
    }
    confirmAction({
      confirmLabel: copies === 1 ? "Remove card" : `Remove ${copies} cards`,
      danger: true,
      message: `Remove ${cardsLabel(copies)} from your Vault?`,
      run: () => {
        subtractVaultSourceCards(selectionIds);
        return vaultRemovedMessage(copies);
      },
      title: "Remove cards"
    });
  }

  function confirmDeleteDeckCardStack(deckId: string, stackKey: string, selectionId: string) {
    const stackCards =
      activeDeck?.deckId === deckId
        ? activeDeck.cards.filter((deckCard) => deckCardStackKey(deckCard.card) === stackKey)
        : [];
    if (stackCards.length === 0) {
      deleteDeckCardStack(deckId, stackKey, selectionId);
      return;
    }
    confirmAction({
      confirmLabel: "Delete card",
      danger: true,
      message: `Remove ${stackCards[0].card.name} from ${activeDeck?.name}?`,
      run: () => {
        // A removal confirmed once the season turned out archived, or while it is read again, changes nothing (#914).
        model.refuseLockedDeckChange();
        deleteDeckCardStack(deckId, stackKey, selectionId);
        return deckRemovedMessage(stackCards.length);
      },
      title: "Delete card"
    });
  }

  function confirmSubtractDeckCardStacks(selectionIds: string[]) {
    const copies = activeDeck
      ? activeDeck.cards.length - removeOneDeckCardPerStack(activeDeck.cards, selectedDeckStackKeys(selectionIds)).length
      : 0;
    if (copies === 0) {
      return;
    }
    confirmAction({
      confirmLabel: copies === 1 ? "Remove card" : `Remove ${copies} cards`,
      danger: true,
      message: `Remove ${cardsLabel(copies)} from ${activeDeck?.name}?`,
      run: () => {
        model.refuseLockedDeckChange();
        subtractDeckCardStacks(selectionIds);
        return deckRemovedMessage(copies);
      },
      title: "Remove cards"
    });
  }

  function confirmDeleteSelectedDeckCardStacks() {
    const selectedStackKeys = new Set(deckStackKeys(deckSelectedCardIds));
    const copies = activeDeck
      ? activeDeck.cards.filter((deckCard) => selectedStackKeys.has(deckCardStackKey(deckCard.card))).length
      : 0;
    if (copies === 0) {
      return;
    }
    confirmAction({
      confirmLabel: copies === 1 ? "Delete card" : `Delete ${copies} cards`,
      danger: true,
      message: `Delete ${copies === 1 ? "1 selected card" : `${copies} selected cards`} from ${activeDeck?.name}?`,
      run: () => {
        model.refuseLockedDeckChange();
        deleteSelectedDeckCardStacks();
        return deckRemovedMessage(copies);
      },
      title: "Delete selected deck cards"
    });
  }

  function selectAllVisibleSearchCards() {
    setSearchSelectedCardIds(visibleSearchSelectionIds);
  }

  function selectAllVisibleVaultCards() {
    setVaultSelectedCardIds(visibleVaultSelectionIds);
  }

  function selectAllVisibleDeckCards() {
    setDeckSelectedCardIds(visibleDeckSelectionIds);
  }

  function selectedSourceCards(
    module: Extract<VaultModule, "Search" | "Vault">,
    selectionIds: string[]
  ): VaultCardSummary[] {
    const selectedIds = new Set(selectionIds);
    if (module === "Search") {
      return paginatedSearchCards.flatMap((card) => {
        const selectionId = sourceCardSelectionKey(card);
        if (!selectedIds.has(selectionId)) {
          return [];
        }

        return repeatSelectedCard(card, selectedSourceCardQuantity("Search", selectionId));
      });
    }

    // The whole owned list: a selection can outlive its page (the unowned toggle, a late unowned catalogue).
    return ownedCards.flatMap((card) => {
      const selectionId = vaultCardSelectionKey(card);
      if (!selectedIds.has(selectionId)) {
        return [];
      }

      return repeatSelectedCard(card, selectedSourceCardQuantity("Vault", selectionId, vaultCardSelectionLimit(card)));
    });
  }

  function selectedCardIdsForModule(module: Extract<VaultModule, "Search" | "Vault">): string[] {
    return module === "Search" ? searchSelectedCardIds : vaultSelectedCardIds;
  }

  function sourceDragSelectionIdsFor(module: Extract<VaultModule, "Search" | "Vault">, selectionId: string): string[] {
    const selectedCardIds = selectedCardIdsForModule(module);
    if (!selectedCardIds.includes(selectionId)) {
      return [selectionId];
    }

    if (module !== "Search") {
      return selectedCardIds;
    }

    const draggedCard = paginatedSearchCards.find((card) => sourceCardSelectionKey(card) === selectionId);
    if (!draggedCard) {
      return [selectionId];
    }

    const hasRelatedSelectedFace = paginatedSearchCards.some(
      (card) =>
        card.cardId === draggedCard.cardId &&
        sourceCardSelectionKey(card) !== selectionId &&
        selectedCardIds.includes(sourceCardSelectionKey(card))
    );
    return hasRelatedSelectedFace ? [selectionId] : selectedCardIds;
  }

  function startSourceCardDrag(
    event: DragEvent<HTMLElement>,
    selectionId: string,
    card: VaultCardSummary,
    module: Extract<VaultModule, "Search" | "Vault">
  ) {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData("text/plain", "psl-source-card-selection");
    setSourceCardDragImage(event, card);
    const dragSelectionIds = sourceDragSelectionIdsFor(module, selectionId);
    sourceDropHandledRef.current = false;
    sourceDragFinishedRef.current = false;
    sourceDragSelectionIdsRef.current = dragSelectionIds;
    sourceDragModuleRef.current = module;
    setSourceDragModule(module);
    setSourceDragSelectionIds(dragSelectionIds);
  }

  function startSourceCardPointerDrag(
    event: MouseEvent<HTMLElement>,
    selectionId: string,
    module: Extract<VaultModule, "Search" | "Vault">
  ) {
    const dragSelectionIds = sourceDragSelectionIdsFor(module, selectionId);
    sourceDropHandledRef.current = false;
    sourceDragFinishedRef.current = false;
    sourcePointerDragStartRef.current = {
      ids: dragSelectionIds,
      module,
      x: event.clientX,
      y: event.clientY
    };
    sourceDragSelectionIdsRef.current = dragSelectionIds;
    sourceDragModuleRef.current = module;
    setSourceDragModule(module);
    setSourceDragSelectionIds(dragSelectionIds);
  }

  function clearSourceDragState() {
    sourcePointerDragStartRef.current = null;
    sourceDragSelectionIdsRef.current = [];
    sourceDragModuleRef.current = null;
    setSourceDragModule(null);
    setSourceDragSelectionIds([]);
    setActiveDeckDropTargetId(null);
    setActiveVaultDropTargetPane(null);
  }


  function finishSourceCardDrag(
    fallbackModule: Extract<VaultModule, "Search" | "Vault"> | null = null,
    fallbackSelectionIds: string[] = []
  ) {
    if (sourceDropHandledRef.current || sourceDragFinishedRef.current) {
      clearSourceDragState();
      return;
    }

    sourceDragFinishedRef.current = true;
    const dragModule = sourceDragModuleRef.current ?? fallbackModule;
    const selectionIds = currentSourceSelectionIds(dragModule);
    const effectiveSelectionIds = selectionIds.length > 0 ? selectionIds : fallbackSelectionIds;
    if (dragModule === "Vault") {
      confirmSubtractVaultSourceCards(effectiveSelectionIds);
    }
    clearSourceDragState();
  }

  function currentSourceSelectionIds(module: Extract<VaultModule, "Search" | "Vault"> | null): string[] {
    if (sourceDragSelectionIdsRef.current.length > 0) {
      return sourceDragSelectionIdsRef.current;
    }

    if (sourceDragSelectionIds.length > 0) {
      return sourceDragSelectionIds;
    }

    if (module === "Search") {
      return searchSelectedCardIds;
    }

    if (module === "Vault") {
      return vaultSelectedCardIds;
    }

    return [];
  }

  function deckDragSelectionIdsFor(selectionId: string): string[] {
    return deckSelectedCardIds.includes(selectionId) ? deckSelectedCardIds : [selectionId];
  }

  function startDeckCardDrag(event: DragEvent<HTMLElement>, selectionId: string, card: VaultCardSummary) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", "psl-deck-card-selection");
    setSourceCardDragImage(event, card);
    const dragSelectionIds = deckDragSelectionIdsFor(selectionId);
    deckDragFinishedRef.current = false;
    deckDragSelectionIdsRef.current = dragSelectionIds;
    setDeckDragSelectionIds(dragSelectionIds);
  }

  function startDeckCardPointerDrag(event: MouseEvent<HTMLElement>, selectionId: string) {
    const dragSelectionIds = deckDragSelectionIdsFor(selectionId);
    deckDragFinishedRef.current = false;
    deckDragSelectionIdsRef.current = dragSelectionIds;
    setDeckDragSelectionIds(dragSelectionIds);
    deckPointerDragStartRef.current = {
      ids: dragSelectionIds,
      x: event.clientX,
      y: event.clientY
    };
  }

  function clearDeckDragState() {
    deckDragSelectionIdsRef.current = [];
    deckPointerDragStartRef.current = null;
    setDeckDragSelectionIds([]);
  }


  function finishDeckCardDrag(fallbackSelectionIds: string[] = []) {
    if (deckDragFinishedRef.current) {
      clearDeckDragState();
      return;
    }

    deckDragFinishedRef.current = true;
    const selectionIds = deckDragSelectionIdsRef.current.length > 0 ? deckDragSelectionIdsRef.current : fallbackSelectionIds;
    confirmSubtractDeckCardStacks(selectionIds);
    clearDeckDragState();
  }

  function finishUnhandledPointerDrag(event: MouseEvent<HTMLElement>) {
    finishUnhandledPointerDragAt(event.clientX, event.clientY);
  }

  function finishUnhandledPointerDragAt(clientX: number, clientY: number) {
    const sourceDragStart = sourcePointerDragStartRef.current;
    if (sourceDragStart) {
      const movement = Math.hypot(clientX - sourceDragStart.x, clientY - sourceDragStart.y);
      if (movement >= 16 && sourceDragStart.module === "Vault" && !sourceDragFinishedRef.current) {
        sourceDragFinishedRef.current = true;
        confirmSubtractVaultSourceCards(sourceDragStart.ids);
      }
      clearSourceDragState();
    }

    const deckDragStart = deckPointerDragStartRef.current;
    if (deckDragStart) {
      const movement = Math.hypot(clientX - deckDragStart.x, clientY - deckDragStart.y);
      if (movement >= 16 && !deckDragFinishedRef.current) {
        deckDragFinishedRef.current = true;
        confirmSubtractDeckCardStacks(deckDragStart.ids);
      }
      clearDeckDragState();
    }
  }

  function enterDeckDropTarget(event: DragEvent<HTMLElement>, deckId: string) {
    if (!sourceDropTargetIsAvailable) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setActiveDeckDropTargetId(deckId);
    setActiveVaultDropTargetPane(null);
  }

  function leaveDeckDropTarget(event: DragEvent<HTMLElement>, deckId: string) {
    const relatedTarget = event.relatedTarget;
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) {
      return;
    }

    setActiveDeckDropTargetId((currentDeckId) => (currentDeckId === deckId ? null : currentDeckId));
  }

  function enterVaultDropTarget(event: DragEvent<HTMLElement>, pane: VaultPane) {
    // Over the Vault the card is no deck's, even when the Vault refuses it: a deck's Vault tab sits inside it (#682).
    setActiveDeckDropTargetId(null);
    if (!vaultDropTargetIsAvailable) {
      return;
    }

    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setActiveVaultDropTargetPane(pane);
  }

  function leaveVaultDropTarget(event: DragEvent<HTMLElement>, pane: VaultPane) {
    const relatedTarget = event.relatedTarget;
    if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) {
      return;
    }

    setActiveVaultDropTargetPane((currentPane) => (currentPane === pane ? null : currentPane));
  }

  // How many copies it adds, 0 for none: a drop only asks whether it took them, an Add button says how many (#935).
  function addSourceCardsToDeck(
    deckId: string,
    selectionIds: string[],
    module: Extract<VaultModule, "Search" | "Vault"> | null
  ): number {
    if (!module) {
      return 0;
    }

    const cardsToAdd = selectedSourceCards(module, selectionIds);
    if (cardsToAdd.length === 0) {
      return 0;
    }

    addCardsToDeck(deckId, cardsToAdd);
    if (module === "Search") {
      setSearchSelectedCardIds([]);
    } else {
      setVaultSelectedCardIds([]);
    }
    sourceDropHandledRef.current = true;
    clearSourceDragState();
    return cardsToAdd.length;
  }

  function addSourceCardsToVault(selectionIds: string[], pane: VaultPane): number {
    const cardsToAdd = selectedSourceCards("Search", selectionIds);
    // A Vault still loading, or one that failed to load, takes no cards (#627).
    if (!isWorkspaceVaultLoaded || cardsToAdd.length === 0) {
      return 0;
    }

    setOwnedCards((currentOwnedCards) => addCardsToOwnedVault(currentOwnedCards, cardsToAdd));
    setSearchSelectedCardIds([]);
    setVaultSelectedCardIds([]);
    setSubmittedVaultFilters({ ...currentVaultFilters });
    setVaultPage(1);
    if (paneModule(pane) !== "Vault") {
      setPaneModule(pane, "Vault");
    }
    sourceDropHandledRef.current = true;
    clearSourceDragState();
    return cardsToAdd.length;
  }

  function dropSourceCardsIntoDeck(event: DragEvent<HTMLElement>, deckId: string) {
    const dragModule = sourceDragModuleRef.current ?? sourceDropModule;
    const selectionIds = currentSourceSelectionIds(dragModule);
    const didDrop = addSourceCardsToDeck(deckId, selectionIds, dragModule);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  function dropSourceCardsIntoVault(event: DragEvent<HTMLElement>, pane: VaultPane) {
    if (sourceDropModule !== "Search") {
      return;
    }

    const didDrop = addSourceCardsToVault(currentSourceSelectionIds("Search"), pane);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  function releaseSourceCardsIntoDeck(event: MouseEvent<HTMLElement>, deckId: string) {
    const dragStart = sourcePointerDragStartRef.current;
    if (!dragStart) {
      return;
    }

    const movement = Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y);
    if (movement < 16) {
      return;
    }

    const didDrop = addSourceCardsToDeck(deckId, dragStart.ids, dragStart.module);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  function releaseSourceCardsIntoVault(event: MouseEvent<HTMLElement>, pane: VaultPane) {
    const dragStart = sourcePointerDragStartRef.current;
    if (!dragStart || dragStart.module !== "Search") {
      return;
    }

    const movement = Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y);
    if (movement < 16) {
      return;
    }

    const didDrop = addSourceCardsToVault(dragStart.ids, pane);
    if (!didDrop) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
  }

  // A source or deck card drag (or a pressed card) is out, so the other workspace on /vault can refuse its drop (#471).
  function cardDragIsOut(): boolean {
    return (
      sourceDragModuleRef.current !== null ||
      sourcePointerDragStartRef.current !== null ||
      deckDragSelectionIdsRef.current.length > 0 ||
      deckPointerDragStartRef.current !== null
    );
  }

  function pointerDragMovedTo(clientX: number, clientY: number): boolean {
    const dragStart = sourcePointerDragStartRef.current ?? deckPointerDragStartRef.current;
    return dragStart !== null && Math.hypot(clientX - dragStart.x, clientY - dragStart.y) >= 16;
  }

  // Ends a drag another workspace refused: nothing is added, and the card stays in its Vault or deck,
  // where a missed drop would take it out.
  function refuseCardDrop() {
    sourceDropHandledRef.current = true;
    clearSourceDragState();
    deckDragFinishedRef.current = true;
    clearDeckDragState();
  }

  function deckDropTargetClassName(deckId: string): string {
    return [
      sourceDropTargetIsAvailable ? "psl-deck-drop-target" : null,
      activeDeckDropTargetId === deckId ? "psl-deck-drop-target-active" : null
    ]
      .filter(Boolean)
      .join(" ");
  }

  function vaultDropTargetClassName(pane: VaultPane): string {
    return [
      vaultDropTargetIsAvailable ? "psl-vault-drop-target" : null,
      activeVaultDropTargetPane === pane ? "psl-vault-drop-target-active" : null
    ]
      .filter(Boolean)
      .join(" ");
  }
  return { toggleSearchCardSelection, toggleVaultCardSelection, toggleDeckCardSelection, selectedSourceCardQuantity, adjustSourceCardQuantity, deleteVaultCards, deleteVaultCard: confirmDeleteVaultCard, subtractVaultSourceCards, deleteSelectedVaultCards: confirmDeleteSelectedVaultCards, handleSaveVault, deleteDeckCardStack: confirmDeleteDeckCardStack, subtractDeckCardStacks, deleteSelectedDeckCardStacks: confirmDeleteSelectedDeckCardStacks, selectAllVisibleSearchCards, selectAllVisibleVaultCards, selectAllVisibleDeckCards, selectedSourceCards, selectedCardIdsForModule, sourceDragSelectionIdsFor, startSourceCardDrag, startSourceCardPointerDrag, clearSourceDragState, finishSourceCardDrag, currentSourceSelectionIds, deckDragSelectionIdsFor, startDeckCardDrag, startDeckCardPointerDrag, clearDeckDragState, finishDeckCardDrag, finishUnhandledPointerDrag, finishUnhandledPointerDragAt, enterDeckDropTarget, leaveDeckDropTarget, enterVaultDropTarget, leaveVaultDropTarget, addSourceCardsToDeck, addSourceCardsToVault, dropSourceCardsIntoDeck, dropSourceCardsIntoVault, releaseSourceCardsIntoDeck, releaseSourceCardsIntoVault, cardDragIsOut, pointerDragMovedTo, refuseCardDrop, deckDropTargetClassName, vaultDropTargetClassName };
}
