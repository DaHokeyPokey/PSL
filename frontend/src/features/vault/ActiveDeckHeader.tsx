import { Download, Hand, ImageIcon, Pencil, RotateCcw, Save, Upload } from "lucide-react";
import { useId, type FormEvent, type ReactNode } from "react";

import type { DeckOwnershipCheckStatus } from "../decks/deckDrafts";
import { deckCardCountLabel } from "./VaultCardPresentation";

export interface ActiveDeckHeaderDeck {
  cardCount: number;
  // Null for a Collection (#283): no size, and its cards come from the Vault, so nothing to save or cover.
  minimumCardCount: number | null;
  name: string;
}

// A deck name being typed (#466), with the server's refusal of the last try.
export interface DeckNameDraft {
  error: string | null;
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
  /** The name being typed in place of the deck's name; null while the name shows. */
  nameDraft: DeckNameDraft | null;
  navigation: ReactNode;
  /** Opens the gallery the deck's cover is chosen from (#467). */
  onChangeCover: () => void;
  onDiscard: () => void;
  /** Opens the export dialog (#274): the saved deck as a file or copied text. */
  onDownload: () => void;
  /** Season decks only; profile decks have nothing to export to. */
  onExport: (() => void) | null;
  onNameDraftChange: (name: string) => void;
  /** Starts editing the name in place. */
  onRename: () => void;
  onRenameCancel: () => void;
  onRenameSubmit: () => void;
  /** Opens the sample hand and draw odds (#662); null for a Collection, which has no deck size. */
  onSampleHand: (() => void) | null;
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
  nameDraft,
  navigation,
  onChangeCover,
  onDiscard,
  onDownload,
  onExport,
  onNameDraftChange,
  onRename,
  onRenameCancel,
  onRenameSubmit,
  onSampleHand,
  onSave,
  ownershipCheckStatus,
  selectionActions
}: ActiveDeckHeaderProps) {
  const nameErrorId = useId();

  function submitName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onRenameSubmit();
  }

  return (
    <div className="psl-vault-source-panel-header psl-active-deck-header">
      <div className="psl-deck-builder-title-block">
        <label className="label psl-eyebrow psl-vault-pane-heading-label" htmlFor="deck-card-search">
          Decks
        </label>
        {deck && nameDraft ? (
          // The name edits in place (#466); Escape or Cancel drops the typed name.
          <form className="psl-active-deck-rename" onSubmit={submitName}>
            <input
              aria-describedby={nameDraft.error ? nameErrorId : undefined}
              aria-invalid={nameDraft.error ? true : undefined}
              aria-label="Deck name"
              autoFocus
              className="input psl-active-deck-name-input"
              maxLength={120}
              onChange={(event) => onNameDraftChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  onRenameCancel();
                }
              }}
              type="text"
              value={nameDraft.name}
            />
            <button className="button psl-vault-toolbar-button" disabled={!nameDraft.name.trim()} type="submit">
              <Save aria-hidden="true" size={15} />
              <span>Save name</span>
            </button>
            <button className="button psl-vault-toolbar-button" onClick={onRenameCancel} type="button">
              Cancel
            </button>
            {nameDraft.error ? (
              <p className="help is-danger" id={nameErrorId}>
                {nameDraft.error}
              </p>
            ) : null}
          </form>
        ) : (
          <h2 className="psl-active-deck-name">
            {deck ? (
              <button className="psl-active-deck-name-button" onClick={onRename} title="Rename deck" type="button">
                {deck.name}
                <Pencil aria-hidden="true" size={15} />
              </button>
            ) : (
              "Deck"
            )}
          </h2>
        )}
        {deck ? (
          // Explicit role: Safari drops list semantics from an unstyled list.
          <ul aria-label="Deck status" className="psl-active-deck-status" role="list">
            <li className="psl-active-deck-count">
              {deck.minimumCardCount === null
                ? deckCardCountLabel(deck.cardCount)
                : `${deck.cardCount} / ${deck.minimumCardCount} cards`}
            </li>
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
            {deck.minimumCardCount === null ? null : (
              <>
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
                <button className="button psl-vault-toolbar-button" onClick={onChangeCover} type="button">
                  <ImageIcon aria-hidden="true" size={15} />
                  <span>Change cover</span>
                </button>
              </>
            )}
            {onSampleHand ? (
              <button
                className="button psl-vault-toolbar-button"
                disabled={deck.cardCount === 0}
                onClick={onSampleHand}
                type="button"
              >
                <Hand aria-hidden="true" size={15} />
                <span>Sample hand</span>
              </button>
            ) : null}
            <button className="button psl-vault-toolbar-button" onClick={onDownload} type="button">
              <Download aria-hidden="true" size={15} />
              <span>Export</span>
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
