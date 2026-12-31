import {
  AlertTriangle,
  ChevronLeft,
  Copy,
  Download,
  ImageIcon,
  MoreHorizontal,
  Pencil,
  Save,
  Trash2,
  Upload
} from "lucide-react";
import { useId, useRef, type FormEvent, type ReactNode } from "react";

import { Meter } from "../../components/Meter";
import type { DeckOwnershipCheckStatus } from "../decks/deckDrafts";
import { boldCounts, deckCardCountLabel } from "./VaultCardPresentation";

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
  /** The open deck and the others its name dropdown switches to (#674). */
  deckId: string;
  deckOptions: Array<{ id: string; name: string }>;
  hasCopyLimitWarning: boolean;
  hasOwnershipWarning: boolean;
  /** "Decks" or "Season decks": the deck library ‹ goes back to. */
  homeLabel: string;
  isCopying: boolean;
  isDeleting: boolean;
  isDirty: boolean;
  isExporting: boolean;
  isSaving: boolean;
  /** An archived season's deck, or one whose season isn't read yet, opens and exports but never changes (#914). */
  isSeasonLocked?: boolean;
  /** The name being typed in place of the deck's name; null while the name shows. */
  nameDraft: DeckNameDraft | null;
  /** Opens the gallery the deck's cover is chosen from (#467). */
  onChangeCover: () => void;
  onCopy: () => void;
  onDelete: () => void;
  onDeckHome: () => void;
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
  onSave: () => void;
  onSwitchDeck: (deckId: string) => void;
  /** The server's ownership check of the draft: still out, or failed (#495). */
  ownershipCheckStatus: DeckOwnershipCheckStatus;
}

// The deck editor's context and status rows (#674): ‹ Decks, the name that also switches decks, rename, the ⋯ menu,
// Discard and Save deck; then the card count with its meter and the status chips.
export function ActiveDeckHeader({
  deck,
  deckId,
  deckOptions,
  hasCopyLimitWarning,
  hasOwnershipWarning,
  homeLabel,
  isCopying,
  isDeleting,
  isDirty,
  isExporting,
  isSaving,
  isSeasonLocked = false,
  nameDraft,
  onChangeCover,
  onCopy,
  onDelete,
  onDeckHome,
  onDiscard,
  onDownload,
  onExport,
  onNameDraftChange,
  onRename,
  onRenameCancel,
  onRenameSubmit,
  onSave,
  onSwitchDeck,
  ownershipCheckStatus
}: ActiveDeckHeaderProps) {
  const nameErrorId = useId();
  const menuRef = useRef<HTMLDetailsElement>(null);
  const isCollection = deck?.minimumCardCount === null;
  const shortBy = deck && deck.minimumCardCount !== null ? Math.max(0, deck.minimumCardCount - deck.cardCount) : 0;

  function submitName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onRenameSubmit();
  }

  // A menu item closes the menu before it runs.
  function menuItem(label: string, icon: ReactNode, onClick: () => void, options: { danger?: boolean; disabled?: boolean } = {}) {
    return (
      <button
        className={options.danger ? "psl-active-deck-menu-item is-danger" : "psl-active-deck-menu-item"}
        disabled={options.disabled}
        onClick={() => {
          if (menuRef.current) {
            menuRef.current.open = false;
          }
          onClick();
        }}
        type="button"
      >
        {icon}
        <span>{label}</span>
      </button>
    );
  }

  return (
    <div className="psl-active-deck-header">
      <div aria-label="Deck actions" className="psl-vault-context-row psl-active-deck-context" role="group">
        <button
          aria-label={`Back to ${homeLabel}`}
          className="button is-small psl-deck-back-button"
          onClick={onDeckHome}
          type="button"
        >
          <ChevronLeft aria-hidden="true" className="psl-vault-icon" size={15} />
          <span>{homeLabel}</span>
        </button>
        {deck ? <h2 className="is-sr-only">{deck.name}</h2> : null}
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
            <button className="button" disabled={!nameDraft.name.trim()} type="submit">
              <Save aria-hidden="true" className="psl-vault-icon" size={15} />
              <span>Save name</span>
            </button>
            <button className="button" onClick={onRenameCancel} type="button">
              Cancel
            </button>
            {nameDraft.error ? (
              <p className="help is-danger" id={nameErrorId}>
                {nameDraft.error}
              </p>
            ) : null}
          </form>
        ) : deck ? (
          <>
            {/* The name also switches decks (#674). */}
            <select
              aria-label="Open deck"
              className="select psl-vault-inline-select psl-active-deck-switch"
              onChange={(event) => onSwitchDeck(event.target.value)}
              value={deckId}
            >
              {deckOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
            {isSeasonLocked ? null : (
              <button
                aria-label="Rename deck"
                className="button psl-button-icon"
                onClick={onRename}
                title="Rename deck"
                type="button"
              >
                <Pencil aria-hidden="true" className="psl-vault-icon" size={15} />
              </button>
            )}
          </>
        ) : (
          <span className="psl-active-deck-placeholder">Deck</span>
        )}
        <span className="psl-vault-row-spacer" />
        {deck ? (
          <>
            <details
              className="psl-active-deck-menu"
              // Escape closes the menu from ⋯ or any item, and focus goes back to ⋯.
              onKeyDown={(event) => {
                if (event.key === "Escape" && menuRef.current?.open) {
                  menuRef.current.open = false;
                  menuRef.current.querySelector("summary")?.focus();
                }
              }}
              ref={menuRef}
            >
              <summary
                aria-label="More deck actions"
                className="button psl-button-icon"
                title="More deck actions"
              >
                <MoreHorizontal aria-hidden="true" className="psl-vault-icon" size={16} />
              </summary>
              <div className="psl-active-deck-menu-list">
                {/* A Collection keeps the default cover (#283). */}
                {isCollection || isSeasonLocked
                  ? null
                  : menuItem("Change cover", <ImageIcon aria-hidden="true" className="psl-vault-icon" size={15} />, onChangeCover)}
                {menuItem("Export", <Download aria-hidden="true" className="psl-vault-icon" size={15} />, onDownload)}
                {onExport
                  ? menuItem(
                      isExporting ? "Exporting Deck" : "Export to Profile",
                      <Upload aria-hidden="true" className="psl-vault-icon" size={15} />,
                      onExport,
                      { disabled: isExporting }
                    )
                  : null}
                {isSeasonLocked ? null : (
                  <>
                    {menuItem(
                      isCopying ? "Copying…" : "Copy deck",
                      <Copy aria-hidden="true" className="psl-vault-icon" size={15} />,
                      onCopy,
                      { disabled: isCopying }
                    )}
                    <hr />
                    {menuItem(
                      isDeleting ? "Deleting…" : "Delete deck",
                      <Trash2 aria-hidden="true" className="psl-vault-icon" size={15} />,
                      onDelete,
                      { danger: true, disabled: isDeleting }
                    )}
                  </>
                )}
              </div>
            </details>
            {isCollection || isSeasonLocked ? null : (
              <>
                <button
                  aria-label="Discard Deck"
                  className="button"
                  disabled={!isDirty || isSaving}
                  onClick={onDiscard}
                  type="button"
                >
                  Discard
                </button>
                <button
                  aria-label={isSaving ? "Saving Deck" : "Save Deck"}
                  className="button is-primary"
                  disabled={!isDirty || isSaving}
                  onClick={onSave}
                  type="button"
                >
                  {isSaving ? "Saving deck" : "Save deck"}
                </button>
              </>
            )}
          </>
        ) : null}
      </div>
      {deck ? (
        // Explicit role: Safari drops list semantics from an unstyled list.
        <ul aria-label="Deck status" className="psl-active-deck-status" role="list">
          {/* "38 of 40 cards" with its number in bold (#788). */}
          <li className="psl-active-deck-count">
            {deck.minimumCardCount === null ? (
              boldCounts(deckCardCountLabel(deck.cardCount))
            ) : (
              <>
                <b>{deck.cardCount}</b> {`of ${deck.minimumCardCount} cards`}
              </>
            )}
          </li>
          {deck.minimumCardCount === null ? null : (
            <li aria-hidden="true" className="psl-active-deck-meter">
              <Meter max={deck.minimumCardCount} value={deck.cardCount} />
            </li>
          )}
          {shortBy > 0 ? <li className="psl-active-deck-short">{shortBy} short</li> : null}
          {isDirty ? <li className="psl-active-deck-chip psl-active-deck-chip-gold">Unsaved changes</li> : null}
          {hasCopyLimitWarning ? (
            <li className="psl-active-deck-chip psl-active-deck-chip-warning">
              <AlertTriangle aria-hidden="true" className="psl-vault-icon" size={13} />
              Copy-limit warning
            </li>
          ) : null}
          {hasOwnershipWarning ? (
            <li className="psl-active-deck-chip psl-active-deck-chip-warning">
              <AlertTriangle aria-hidden="true" className="psl-vault-icon" size={13} />
              Ownership warning
            </li>
          ) : null}
          {ownershipCheckStatus === "checking" ? <li className="psl-active-deck-chip">Checking ownership</li> : null}
          {ownershipCheckStatus === "failed" ? (
            <li className="psl-active-deck-chip psl-active-deck-chip-warning">Ownership check failed</li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
