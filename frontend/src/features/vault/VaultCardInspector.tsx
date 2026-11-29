import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import {
  CardTypeIcon,
  ManaCost,
  RarityTag,
  SetSymbol,
  VaultCardImage,
  VaultTransformIcon,
  cardDisplayName,
  cardTypeTags,
  formatOracleParagraph,
  oracleParagraphs,
  vaultCardFaceDetails,
  vaultCardFaceImageUri
} from "./VaultCardPresentation";
import type { VaultCardSummary } from "./vaultDeckBuilderTypes";

export function VaultCardInspector({
  card,
  onClose
}: {
  card: VaultCardSummary;
  onClose: () => void;
}) {
  const displayName = cardDisplayName(card.name);
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const dialogRef = useRef<HTMLElement>(null);
  const faceDetails = vaultCardFaceDetails(card, shownFaceIndex);
  const canFlip = vaultCardFaceImageUri(card, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;
  const typeTags = cardTypeTags(faceDetails.typeLine);
  const keywordTags = faceDetails.keywords;

  // Same focus contract as ConfirmationDialog: focus moves in on open and back to the opener on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogFocusables(dialogRef.current)[0]?.focus();
    return () => opener?.focus();
  }, []);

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
        {/* Focusable so keyboard users can scroll details that overflow short screens. */}
        <div className="modal-card-body psl-card-inspector-body psl-vault-card-modal-body" tabIndex={0}>
          <div aria-label="Card image" className="psl-card-inspector-art" role="group">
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
          </div>
          <div aria-label="Card rules" className="content psl-card-modal-details" role="group">
            <h2 className="psl-card-inspector-name">{displayName}</h2>
            {faceDetails.manaCost ? <ManaCost manaCost={faceDetails.manaCost} /> : null}
            {faceDetails.typeLine ? (
              <p className="psl-card-inspector-type-line">
                <CardTypeIcon typeLine={faceDetails.typeLine} />
                {faceDetails.typeLine}
              </p>
            ) : null}
            {faceDetails.oracleText ? (
              <div className="psl-card-modal-oracle psl-card-inspector-oracle">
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
          </div>
          <div aria-label="Card printing" className="psl-card-modal-details psl-card-modal-tag-stack" role="group">
            <p className="psl-card-modal-set-line">
              <SetSymbol card={card} />
              {card.setName} ({card.setCode}) #{card.collectorNumber}
            </p>
            <div className="tags psl-card-modal-metadata">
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
      </section>
    </div>
  );
}

// The inspector's tab order is its buttons plus the focusable scroll body.
function dialogFocusables(dialog: HTMLElement | null): HTMLElement[] {
  return Array.from(dialog?.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]') ?? []);
}
