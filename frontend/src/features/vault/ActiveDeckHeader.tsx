import { RotateCcw, Save, Upload } from "lucide-react";
import type { ReactNode } from "react";

import type { DeckOwnershipCheckStatus } from "../decks/deckDrafts";

export interface ActiveDeckHeaderDeck {
  cardCount: number;
  minimumCardCount: number;
  name: string;
}

export interface ActiveDeckHeaderProps {
  /** Null until a deck is loaded: the header then shows a placeholder name and no actions. */
  deck: ActiveDeckHeaderDeck | null;
  hasCopyLimitWarning: boolean;
  hasOwnershipWarning: boolean;
  isDirty: boolean;
  isExporting: boolean;
  isSaving: boolean;
  navigation: ReactNode;
  onDiscard: () => void;
  /** Season decks only; profile decks have nothing to export to. */
  onExport: (() => void) | null;
  onSave: () => void;
  /** The server's ownership check of the draft: still out, or failed (#495). */
  ownershipCheckStatus: DeckOwnershipCheckStatus;
  selectionActions: ReactNode;
}

export function ActiveDeckHeader({
  deck,
  hasCopyLimitWarning,
  hasOwnershipWarning,
  isDirty,
  isExporting,
  isSaving,
  navigation,
  onDiscard,
  onExport,
  onSave,
  ownershipCheckStatus,
  selectionActions
}: ActiveDeckHeaderProps) {
  return (
    <div className="psl-vault-source-panel-header psl-active-deck-header">
      <div className="psl-deck-builder-title-block">
        <label className="label psl-eyebrow psl-vault-pane-heading-label" htmlFor="deck-card-search">
          Decks
        </label>
        <h2 className="psl-active-deck-name">{deck?.name ?? "Deck"}</h2>
        {deck ? (
          // Explicit role: Safari drops list semantics from an unstyled list.
          <ul aria-label="Deck status" className="psl-active-deck-status" role="list">
            <li className="psl-active-deck-count">{`${deck.cardCount} / ${deck.minimumCardCount} cards`}</li>
            {isDirty ? <li className="psl-active-deck-chip">Unsaved changes</li> : null}
            {hasCopyLimitWarning ? (
              <li className="psl-active-deck-chip psl-active-deck-chip-warning">Copy-limit warning</li>
            ) : null}
            {hasOwnershipWarning ? (
              <li className="psl-active-deck-chip psl-active-deck-chip-warning">Ownership warning</li>
            ) : null}
            {ownershipCheckStatus === "checking" ? <li className="psl-active-deck-chip">Checking ownership</li> : null}
            {ownershipCheckStatus === "failed" ? (
              <li className="psl-active-deck-chip psl-active-deck-chip-warning">Ownership check failed</li>
            ) : null}
          </ul>
        ) : null}
      </div>
      <div className="psl-active-deck-controls">
        {deck ? (
          <div aria-label="Deck actions" className="psl-active-deck-actions" role="group">
            <button
              className="button psl-vault-toolbar-button"
              disabled={!isDirty || isSaving}
              onClick={onSave}
              type="button"
            >
              <Save aria-hidden="true" size={15} />
              <span>{isSaving ? "Saving Deck" : "Save Deck"}</span>
            </button>
            <button
              className="button psl-vault-toolbar-button"
              disabled={!isDirty || isSaving}
              onClick={onDiscard}
              type="button"
            >
              <RotateCcw aria-hidden="true" size={15} />
              <span>Discard Deck</span>
            </button>
            {onExport ? (
              <button
                className="button psl-vault-toolbar-button"
                disabled={isExporting}
                onClick={onExport}
                type="button"
              >
                <Upload aria-hidden="true" size={15} />
                <span>{isExporting ? "Exporting Deck" : "Export to Profile"}</span>
              </button>
            ) : null}
          </div>
        ) : null}
        {selectionActions}
        <div aria-label="Deck navigation" className="psl-active-deck-nav" role="group">
          {navigation}
        </div>
      </div>
    </div>
  );
}
