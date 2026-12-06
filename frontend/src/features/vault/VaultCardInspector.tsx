import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { useParams, useSearchParams } from "react-router-dom";

import { loadCard } from "../../api/cards";
import { ApiClientError } from "../../api/client";
import {
  loadProfileDeckCardUsage,
  loadSeasonCardUsage,
  type DeckCardUsage,
  type SeasonDeckStats
} from "../../api/decks";
import { loadProfileVault } from "../../api/profile";
import {
  changeCardPoolFinish,
  loadCompleteCardPool,
  type CardFinish,
  type CardPoolEntry,
  type CardPoolFinishChange
} from "../../api/vault";
import { useAuthSession } from "../../app/AuthSessionContext";
import {
  announce,
  OPENER_UNREACHABLE,
  openViewerWindow,
  PAGE_ID,
  useAnnouncements,
  ViewerWindowFrame,
  WindowBlockedNote,
  type ViewerWindowOutcome
} from "../../app/viewerWindows";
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
  cardTypeTags,
  formatOracleParagraph,
  oracleParagraphs,
  ownedVaultCardFromProfileVaultEntry,
  ownedVaultCardFromSeasonCardPoolEntry,
  safeVaultPersistenceError,
  vaultCardFaceDetails,
  vaultCardFaceImageUri,
  vaultCardFromSearchItem
} from "./VaultCardPresentation";
import type { OwnedVaultCard, VaultCardSummary } from "./vaultDeckBuilderTypes";

export function VaultCardInspector({
  card,
  inWindow = false,
  onClose,
  usage,
  windowBlocked = false
}: {
  card: VaultCardSummary;
  // In its own window (#475): the card alone, without the pop-up around it.
  inWindow?: boolean;
  onClose: () => void;
  // The player's copies, decks and record for the card (#258); left out, only the printed card shows.
  usage?: VaultCardInspectorUsage;
  // The pop-up stands in for a window the browser blocked.
  windowBlocked?: boolean;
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
  const canFlip = vaultCardFaceImageUri(shownCard, 1) !== null;
  const isShowingBackFace = shownFaceIndex > 0;
  const typeTags = cardTypeTags(faceDetails.typeLine);
  const keywordTags = faceDetails.keywords;
  const hasUsage = usage !== undefined;
  const usageSeasonId = usage?.seasonId;
  const usageReloadKey = usage?.reloadKey;

  // Same focus contract as ConfirmationDialog: focus moves in on open and back to the opener on close.
  useEffect(() => {
    if (inWindow) {
      return;
    }
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogFocusables(dialogRef.current)[0]?.focus();
    return () => opener?.focus();
  }, [inWindow]);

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
  }, [card.name, hasUsage, usageReloadKey, usageSeasonId]);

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

  if (inWindow) {
    return (
      <>
        <section aria-label={`${displayName} details`} className="psl-vault-card-modal psl-card-inspector">
          {body}
        </section>
        {confirmElements}
      </>
    );
  }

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
          {windowBlocked ? <WindowBlockedNote /> : null}
          {body}
        </section>
      </div>
      {confirmElements}
    </>
  );
}

// Opens the card in its own window (#475). The address carries the pop-up's usage, so the window follows the same
// rules; without usage it shows the card's details only (#328). "blocked" or "narrow": show the in-page pop-up.
export function openCardWindow(
  cardId: string,
  usage?: { poolEntryId?: string; seasonId?: string }
): ViewerWindowOutcome {
  const params = new URLSearchParams();
  if (usage) {
    params.set("opener", PAGE_ID);
    if (usage.seasonId) {
      params.set("season", usage.seasonId);
    } else {
      params.set("vault", "profile");
    }
    if (usage.poolEntryId) {
      params.set("entry", usage.poolEntryId);
    }
  }
  const query = params.toString();
  return openViewerWindow("card", `/window/cards/${encodeURIComponent(cardId)}${query ? `?${query}` : ""}`);
}

// A card's own window (#475). Its address carries the usage: `vault=profile` for the Vault's copies and profile
// decks, `season` for the Season Pool's copies, season decks and card record (`entry` adds the pool row's Change
// finish), and neither for the card's details only (#328). Copies are the saved ones: the window cannot see unsaved
// edits on the page that opened it.
export function CardWindow() {
  const { printingId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const seasonId = searchParams.get("season") || undefined;
  const hasUsage = seasonId !== undefined || searchParams.get("vault") === "profile";
  const poolEntryId = searchParams.get("entry");
  const openerId = searchParams.get("opener");
  const session = useAuthSession();
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const [card, setCard] = useState<VaultCardSummary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ownedCards, setOwnedCards] = useState<OwnedVaultCard[] | null>(null);
  const [ownedCardsError, setOwnedCardsError] = useState<string | null>(null);
  const [isChangingFinish, setIsChangingFinish] = useState(false);
  // Bumped when another page or window changed what the usage counts: the copies and decks load again.
  const [reloadKey, setReloadKey] = useState(0);
  // Bumped by every finish change this window takes in, so a load sent before it is dropped.
  const finishChangesRef = useRef(0);
  const [openDeckError, setOpenDeckError] = useState<string | null>(null);

  useAnnouncements((message) => {
    // A renamed deck (#466) loads the deck tags again for its new name.
    const isChanged = seasonId
      ? (message.type === "season-pool-changed" || message.type === "deck-renamed") && message.seasonId === seasonId
      : // The Vault: imports, and Weekly Add saves, which change its season holds; imported decks may hold the card.
        message.type === "vault-changed" ||
        message.type === "season-pool-changed" ||
        message.type === "profile-deck-imported" ||
        (message.type === "deck-renamed" && message.seasonId === undefined);
    if (hasUsage && isChanged) {
      setReloadKey((key) => key + 1);
    }
  });

  useEffect(() => {
    let isCurrent = true;
    loadCard(printingId).then(
      (item) => {
        if (isCurrent) {
          setCard(vaultCardFromSearchItem(item));
        }
      },
      () => {
        if (isCurrent) {
          setLoadError("We could not load this card.");
        }
      }
    );
    return () => {
      isCurrent = false;
    };
  }, [printingId]);

  useEffect(() => {
    if (!hasUsage || !currentUserId) {
      return;
    }
    let isCurrent = true;
    const changesAtStart = finishChangesRef.current;
    const isTakenIn = () => isCurrent && finishChangesRef.current === changesAtStart;
    const request = seasonId
      ? loadCompleteCardPool(seasonId, currentUserId).then((entries) =>
          entries.map(ownedVaultCardFromSeasonCardPoolEntry)
        )
      : loadProfileVault().then((vault) => vault.items.map(ownedVaultCardFromProfileVaultEntry));
    request.then(
      (loaded) => {
        if (isTakenIn()) {
          setOwnedCards(loaded);
        }
      },
      (caught: unknown) => {
        if (isTakenIn()) {
          setOwnedCardsError(
            safeVaultPersistenceError(
              caught,
              seasonId ? "We could not load this Season Pool." : "We could not load your Vault."
            )
          );
        }
      }
    );
    return () => {
      isCurrent = false;
    };
  }, [currentUserId, hasUsage, reloadKey, seasonId]);

  const poolEntry = poolEntryId
    ? ownedCards?.find((owned) => owned.ownershipId === poolEntryId)?.poolEntry
    : undefined;

  async function changeFinish(entry: CardPoolEntry, toFinish: CardFinish, quantity: number) {
    setIsChangingFinish(true);
    try {
      const change = await changeCardPoolFinish({
        cardPrintingId: entry.card.id,
        fromFinish: entry.finish,
        quantity,
        seasonId: entry.seasonId,
        toFinish
      });
      finishChangesRef.current += 1;
      setOwnedCards((cards) => (cards ? withChangedPoolRows(cards, change) : cards));
      // The Season Vault that opened the window reloads its pool, as after a Weekly Add save.
      announce({ deckIds: [], seasonId: entry.seasonId, type: "season-pool-changed" });
    } finally {
      setIsChangingFinish(false);
    }
  }

  // A deck tag opens the deck on the page that opened the window, as the pop-up opens it on its own page.
  function openDeck(deckId: string) {
    if (openerId && !announce({ deckId, pageId: openerId, seasonId, type: "open-deck" })) {
      setOpenDeckError(`${OPENER_UNREACHABLE} Open the deck from there.`);
      return;
    }
    window.close();
  }

  return (
    <ViewerWindowFrame
      isLoading={card === null}
      loadError={loadError}
      title={card ? cardDisplayName(card.name) : "Card"}
    >
      {openDeckError ? (
        <p className="notification is-warning is-light" role="alert">
          {openDeckError}
        </p>
      ) : null}
      {card ? (
        <VaultCardInspector
          card={card}
          inWindow
          onClose={() => window.close()}
          usage={
            hasUsage
              ? {
                  ownedCards,
                  ownedCardsError,
                  seasonId,
                  onOpenDeck: openerId ? openDeck : undefined,
                  reloadKey,
                  finishChange: poolEntry
                    ? {
                        entry: poolEntry,
                        isPending: isChangingFinish,
                        onChange: (toFinish, quantity) => changeFinish(poolEntry, toFinish, quantity)
                      }
                    : undefined
                }
              : undefined
          }
        />
      ) : null}
    </ViewerWindowFrame>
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
  // Set for a stored Season Pool row: Change finish moves its copies to another finish (#334).
  finishChange?: ChangeFinishFormProps;
  // Bumped when another page or window changed the player's decks, so the card's decks load again (#475).
  reloadKey?: number;
}

interface ChangeFinishFormProps {
  entry: CardPoolEntry;
  // Held by the page, so a closed and reopened pop-up still waits for a change that is out.
  isPending: boolean;
  onChange: (toFinish: CardFinish, quantity: number) => Promise<void>;
}

function ChangeFinishForm({
  cardName,
  confirmAction,
  entry,
  isPending,
  onChange
}: ChangeFinishFormProps & { cardName: string; confirmAction: (request: ConfirmActionRequest) => void }) {
  const otherFinishes = entry.card.finishes.filter(
    (finish): finish is CardFinish =>
      (finish === "nonfoil" || finish === "foil" || finish === "etched") && finish !== entry.finish
  );
  const [quantity, setQuantity] = useState(1);
  const [toFinish, setToFinish] = useState(otherFinishes[0]);

  // Included basic lands are never stored (#333), so they have no copies to move.
  if (entry.includedBasicLand || !toFinish) {
    return null;
  }

  // Asks first; a refused change keeps its reason in the confirm step (#361).
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const copies = `${quantity} ${quantity === 1 ? "copy" : "copies"}`;
    confirmAction({
      confirmLabel: "Change finish",
      message: `Move ${copies} of ${cardName} from ${entry.finish} to ${toFinish}?`,
      run: async () => {
        try {
          await onChange(toFinish, quantity);
        } catch (caught) {
          throw new Error(finishChangeError(caught));
        }
        setQuantity(1);
      },
      success: `Moved ${copies} to ${toFinish}.`,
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
            max={entry.quantity}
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
            disabled={isPending || quantity < 1 || quantity > entry.quantity}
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

// These pool rule messages are written for players; other 422s, like request validation, stay generic.
const FINISH_CHANGE_RULE_CODES = [
  "card_pool_finish_in_open_weekly_add",
  "invalid_quantity_delta",
  "invalid_finish_change",
  "finish_not_available",
  "season_archived"
];

function finishChangeError(error: unknown): string {
  const message =
    error instanceof ApiClientError && FINISH_CHANGE_RULE_CODES.includes(error.code ?? "") ? error.error?.message.trim() : "";
  return message || safeVaultPersistenceError(error, "The finish could not be changed.");
}

// The inspector's tab order is its buttons and Change finish fields plus the focusable scroll body.
function dialogFocusables(dialog: HTMLElement | null): HTMLElement[] {
  return Array.from(
    dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]'
    ) ?? []
  );
}
