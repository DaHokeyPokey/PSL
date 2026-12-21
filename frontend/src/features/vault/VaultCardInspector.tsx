import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
  loadProfileDeckCardUsage,
  loadSeasonCardUsage,
  type DeckCardUsage,
  type SeasonDeckStats
} from "../../api/decks";
import type { CardFinish, CardPoolFinishChange } from "../../api/vault";
import { useConfirmAction, type ConfirmActionRequest } from "../../components/useConfirmAction";
import { MatchRecordLine } from "./DeckMatchesPanel";
import {
  CardTypeIcon,
  ManaCost,
  RarityTag,
  SetSymbol,
  VaultCardImage,
  VaultTransformIcon,
  cardDisplayName,
  cardPartDetails,
  cardTypeTags,
  formatOracleParagraph,
  oracleParagraphs,
  ownedVaultCardFromSeasonCardPoolEntry,
  safeVaultPersistenceError,
  vaultCardFaceDetails,
  vaultCardFaceImageUri,
  type VaultCardFaceDetails
} from "./VaultCardPresentation";
import type { OwnedVaultCard, VaultCardSummary } from "./vaultDeckBuilderTypes";

// The shown face's, or one half's, cost, type, rules text and stats.
function CardFaceRules({ details }: { details: VaultCardFaceDetails }) {
  return (
    <>
      {details.manaCost ? <ManaCost manaCost={details.manaCost} /> : null}
      {details.typeLine ? (
        <p className="psl-card-inspector-type-line">
          <CardTypeIcon typeLine={details.typeLine} />
          {details.typeLine}
        </p>
      ) : null}
      {details.oracleText ? (
        <div className="psl-card-modal-oracle psl-card-inspector-oracle">
          {oracleParagraphs(details.oracleText).map((paragraph, index) => (
            <p className="psl-card-modal-oracle-paragraph" key={`${index}-${paragraph}`}>
              {formatOracleParagraph(paragraph)}
            </p>
          ))}
        </div>
      ) : null}
      {details.power || details.toughness ? (
        <p className="psl-card-modal-power">
          {details.power ?? "-"} / {details.toughness ?? "-"}
        </p>
      ) : null}
    </>
  );
}

export function VaultCardInspector({
  card,
  onClose,
  usage
}: {
  card: VaultCardSummary;
  onClose: () => void;
  // The player's copies, decks and record for the card (#258); left out, only the printed card shows.
  usage?: VaultCardInspectorUsage;
}) {
  const displayName = cardDisplayName(card.name);
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const [shownPrintingId, setShownPrintingId] = useState(card.cardId);
  const [cardUsage, setCardUsage] = useState<CardUsageState>({ status: "loading" });
  const dialogRef = useRef<HTMLElement>(null);
  // Rendered beside the pop-up, not in it, so the confirm step's keys never reach the pop-up's own (#361).
  const { confirmAction, confirmElements } = useConfirmAction();
  const ownedCards = usage?.ownedCards ?? null;
  const ownedPrintings = ownedCards ? ownedPrintingsOfCard(card, ownedCards) : [];
  const shownPrinting = ownedPrintings.find((printing) => printing.card.cardId === shownPrintingId);
  const shownCard = shownPrintingId !== card.cardId && shownPrinting ? withPrinting(card, shownPrinting) : card;
  const shownOwnedCount =
    ownedPrintings.find((printing) => printing.card.cardId === shownCard.cardId)?.quantity ?? 0;
  const faceDetails = vaultCardFaceDetails(shownCard, shownFaceIndex);
  const partDetails = cardPartDetails(shownCard.imageUris);
  const canFlip = vaultCardFaceImageUri(shownCard, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;
  const typeTags = cardTypeTags(faceDetails.typeLine);
  const keywordTags = faceDetails.keywords;
  const hasUsage = usage !== undefined;
  const usageSeasonId = usage?.seasonId;

  // Same focus contract as ConfirmationDialog: focus moves in on open and back to the opener on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogFocusables(dialogRef.current)[0]?.focus();
    return () => opener?.focus();
  }, []);

  // By card name, so every printing counts; the season workspace adds the card record.
  useEffect(() => {
    if (!hasUsage) {
      return;
    }

    let isCurrent = true;
    const request: Promise<{ decks: DeckCardUsage[]; record: SeasonDeckStats | null }> = usageSeasonId
      ? loadSeasonCardUsage(usageSeasonId, card.name)
      : loadProfileDeckCardUsage(card.name).then((decks) => ({ decks, record: null }));
    request.then(
      (loaded) => {
        if (isCurrent) {
          setCardUsage({ status: "loaded", ...loaded });
        }
      },
      () => {
        if (isCurrent) {
          setCardUsage({ status: "error" });
        }
      }
    );
    return () => {
      isCurrent = false;
    };
  }, [card.name, hasUsage, usageSeasonId]);

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }

    if (event.key !== "Tab") {
      return;
    }

    const focusable = dialogFocusables(dialogRef.current);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  // Focusable so keyboard users can scroll details that overflow short screens.
  const body = (
    <div className="modal-card-body psl-card-inspector-body psl-vault-card-modal-body" tabIndex={0}>
      <div aria-label="Card image" className="psl-card-inspector-art" role="group">
        <div
          className={`psl-card-modal-image-frame${canFlip ? " psl-card-modal-image-frame-flippable" : ""}`}
        >
          <VaultCardImage card={shownCard} className="psl-card-modal-image" faceIndex={shownFaceIndex} />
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
      </div>
      <div aria-label="Card rules" className="content psl-card-modal-details" role="group">
        <h2 className="psl-card-inspector-name">{displayName}</h2>
        {partDetails.length > 0 ? (
          partDetails.map((part, index) => (
            <div
              aria-label={part.name ?? undefined}
              className="psl-card-modal-details"
              key={`${index}-${part.name}`}
              role="group"
            >
              {part.name ? <h3 className="psl-card-inspector-part-name">{part.name}</h3> : null}
              <CardFaceRules details={part} />
            </div>
          ))
        ) : (
          <CardFaceRules details={faceDetails} />
        )}
      </div>
      <div aria-label="Card printing" className="psl-card-modal-details psl-card-modal-tag-stack" role="group">
        <p className="psl-card-modal-set-line">
          <SetSymbol card={shownCard} />
          {shownCard.setName} ({shownCard.setCode}) #{shownCard.collectorNumber}
        </p>
        {usage ? (
          <p className="psl-card-inspector-owned">
            {ownedCards
              ? `You own ${shownOwnedCount}`
              : (usage.ownedCardsError ?? `Loading your ${usage.seasonId ? "Season Pool" : "Vault"}…`)}
          </p>
        ) : null}
        {/* Owned printings only; offered whenever one differs from the card the pop-up opened on. */}
        {ownedPrintings.some((printing) => printing.card.cardId !== card.cardId) ? (
          <div aria-label="Printings you own" className="tags psl-card-inspector-choices" role="group">
            {ownedPrintings.map(({ card: printing }) => (
              <button
                aria-label={`Show ${printing.setName} (${printing.setCode}) #${printing.collectorNumber}`}
                aria-pressed={printing.cardId === shownCard.cardId}
                className="tag psl-card-inspector-choice"
                key={printing.cardId}
                onClick={() => setShownPrintingId(printing.cardId)}
                type="button"
              >
                {printing.setCode} #{printing.collectorNumber}
              </button>
            ))}
          </div>
        ) : null}
        <div className="tags psl-card-modal-metadata">
          {shownCard.rarity ? <RarityTag rarity={shownCard.rarity} /> : null}
          {shownCard.finishes.map((finish) => (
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
        {/* Only on the printing the pop-up opened on: the form moves that row's copies. */}
        {usage?.finishChange && shownCard.cardId === card.cardId ? (
          <ChangeFinishForm {...usage.finishChange} cardName={displayName} confirmAction={confirmAction} />
        ) : null}
      </div>
      {usage ? <CardUseDetails cardUsage={cardUsage} onOpenDeck={usage.onOpenDeck} /> : null}
    </div>
  );

  return (
    <>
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
          className="modal-card psl-card-modal psl-vault-card-modal psl-card-inspector"
          onKeyDown={handleKeyDown}
          ref={dialogRef}
          role="dialog"
          tabIndex={-1}
        >
          <button
            aria-label="Close card details"
            className="delete psl-card-modal-close psl-vault-card-modal-close"
            onClick={onClose}
            type="button"
          />
          {body}
        </section>
      </div>
      {confirmElements}
    </>
  );
}

// A finish change's two rows replace or join the loaded pool (#334), so it updates without a reload.
export function withChangedPoolRows(cards: OwnedVaultCard[], change: CardPoolFinishChange): OwnedVaultCard[] {
  const changed = [change.fromEntry, change.toEntry].map(ownedVaultCardFromSeasonCardPoolEntry);
  return [
    ...cards.map((card) => changed.find((next) => next.ownershipId === card.ownershipId) ?? card),
    ...changed.filter((next) => !cards.some((card) => card.ownershipId === next.ownershipId))
  ];
}

export interface VaultCardInspectorUsage {
  // The open table's owned list (the Vault draft or the Season Pool); null until it loads.
  ownedCards: readonly OwnedVaultCard[] | null;
  // Why the owned list didn't load, shown in place of loading; null while it is still loading.
  ownedCardsError?: string | null;
  // Set in the season workspace: that season's decks and the card record. Unset, the profile decks.
  seasonId?: string;
  // Unset until the page has its deck list, so a tag only opens a deck the page can load.
  onOpenDeck?: (deckId: string) => void;
  // Set for a stored Season Pool row (#334) or the player's own copies in a Vault card (#577): Change finish
  // moves its copies to another finish.
  finishChange?: ChangeFinishFormProps;
}

interface ChangeFinishFormProps {
  // The finish the copies are in, and the finishes the printing comes in.
  finish: CardFinish;
  finishes: readonly string[];
  // The copies that can move; none hides the form.
  movableQuantity: number;
  // Held by the page, so a closed and reopened pop-up still waits for a change that is out.
  isPending: boolean;
  onChange: (toFinish: CardFinish, quantity: number) => Promise<void> | void;
  // Ends the success message: the Vault's change is a draft that Save Vault keeps.
  successNote?: string;
}

function ChangeFinishForm({
  cardName,
  confirmAction,
  finish,
  finishes,
  isPending,
  movableQuantity,
  onChange,
  successNote
}: ChangeFinishFormProps & { cardName: string; confirmAction: (request: ConfirmActionRequest) => void }) {
  const otherFinishes = finishes.filter(
    (printed): printed is CardFinish =>
      (printed === "nonfoil" || printed === "foil" || printed === "etched") && printed !== finish
  );
  const [quantity, setQuantity] = useState(1);
  const [toFinish, setToFinish] = useState(otherFinishes[0]);

  if (movableQuantity < 1 || !toFinish) {
    return null;
  }

  // Asks first; a refused change keeps its reason in the confirm step (#361).
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const copies = `${quantity} ${quantity === 1 ? "copy" : "copies"}`;
    confirmAction({
      confirmLabel: "Change finish",
      message: `Move ${copies} of ${cardName} from ${finish} to ${toFinish}?`,
      run: async () => {
        try {
          await onChange(toFinish, quantity);
        } catch (caught) {
          throw new Error(safeVaultPersistenceError(caught, "The finish could not be changed."));
        }
        setQuantity(1);
      },
      success: `Moved ${copies} to ${toFinish}.${successNote ? ` ${successNote}` : ""}`,
      title: "Change finish"
    });
  };

  return (
    <form aria-label="Change finish" className="psl-card-inspector-finish-change" onSubmit={submit}>
      <h3 className="psl-card-inspector-usage-title">Change finish</h3>
      <div className="field is-grouped is-grouped-multiline">
        <label className="control">
          <span className="label is-small">Copies</span>
          <input
            className="input is-small"
            disabled={isPending}
            max={movableQuantity}
            min={1}
            onChange={(event) => setQuantity(Math.trunc(Number(event.target.value)) || 0)}
            type="number"
            value={quantity}
          />
        </label>
        <label className="control">
          <span className="label is-small">New finish</span>
          <span className="select is-small">
            <select
              disabled={isPending}
              onChange={(event) => setToFinish(event.target.value as CardFinish)}
              value={toFinish}
            >
              {otherFinishes.map((finish) => (
                <option key={finish} value={finish}>
                  {finish}
                </option>
              ))}
            </select>
          </span>
        </label>
        <div className="control">
          <button
            className="button is-small is-primary"
            disabled={isPending || quantity < 1 || quantity > movableQuantity}
            type="submit"
          >
            Change finish
          </button>
        </div>
      </div>
    </form>
  );
}

type CardUsageState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "loaded"; decks: DeckCardUsage[]; record: SeasonDeckStats | null };

interface OwnedPrinting {
  card: OwnedVaultCard;
  finishes: string[];
  quantity: number;
}

// Owned printings of the card, matched by name. Pool entries are per finish, so each printing's
// copies add up.
function ownedPrintingsOfCard(card: VaultCardSummary, ownedCards: readonly OwnedVaultCard[]): OwnedPrinting[] {
  const printings = new Map<string, OwnedPrinting>();
  for (const owned of ownedCards) {
    if (owned.name !== card.name || owned.quantity <= 0) {
      continue;
    }
    const printing = printings.get(owned.cardId);
    if (printing) {
      printing.quantity += owned.quantity;
      printing.finishes = [...new Set([...printing.finishes, ...owned.finishes])];
    } else {
      printings.set(owned.cardId, { card: owned, finishes: owned.finishes, quantity: owned.quantity });
    }
  }
  return [...printings.values()];
}

// Another printing changes the image, set line and printing tags; the card's rules stay.
function withPrinting(card: VaultCardSummary, printing: OwnedPrinting): VaultCardSummary {
  const { cardId, collectorNumber, imageUris, rarity, setCode, setGroupCode, setGroupName, setIconSvgUri, setName } =
    printing.card;
  return {
    ...card,
    cardId,
    collectorNumber,
    finishes: printing.finishes,
    imageUris,
    rarity,
    setCode,
    setGroupCode,
    setGroupName,
    setIconSvgUri,
    setName
  };
}

function CardUseDetails({
  cardUsage,
  onOpenDeck
}: {
  cardUsage: CardUsageState;
  onOpenDeck?: (deckId: string) => void;
}) {
  return (
    <div aria-label="Card use" className="psl-card-modal-details psl-card-inspector-usage" role="group">
      <h3 className="psl-card-inspector-usage-title">In your decks</h3>
      {cardUsage.status === "loading" ? <p>Loading your decks…</p> : null}
      {cardUsage.status === "error" ? <p>We could not load your decks for this card.</p> : null}
      {cardUsage.status === "loaded" ? (
        <>
          {cardUsage.decks.length === 0 ? (
            <p>Not in any of your decks.</p>
          ) : (
            <div className="tags psl-card-inspector-choices">
              {cardUsage.decks.map((deck) => (
                <button
                  aria-label={`Open ${deck.name}, ${deck.copyCount} ${deck.copyCount === 1 ? "copy" : "copies"}`}
                  className="tag psl-card-inspector-choice"
                  disabled={!onOpenDeck}
                  key={deck.deckId}
                  onClick={() => onOpenDeck?.(deck.deckId)}
                  type="button"
                >
                  {deck.name} ×{deck.copyCount}
                </button>
              ))}
            </div>
          )}
          {cardUsage.record ? (
            <>
              <h3 className="psl-card-inspector-usage-title">Card record</h3>
              {cardUsage.record.matchesPlayed > 0 ? (
                <MatchRecordLine stats={cardUsage.record} />
              ) : (
                <p>No counted matches with this card yet.</p>
              )}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// The inspector's tab order is its buttons and Change finish fields plus the focusable scroll body.
function dialogFocusables(dialog: HTMLElement | null): HTMLElement[] {
  return Array.from(
    dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]'
    ) ?? []
  );
}
