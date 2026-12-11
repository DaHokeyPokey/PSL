import { Hand, RotateCcw, Shuffle, ArrowDownToLine } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import {
  averageOpeningHandLands,
  cardByTurnOdds,
  formatChance,
  landDropOdds,
  openingHandLandOdds,
  type TurnChance
} from "./deckOdds";
import {
  OPENING_HAND_SIZE,
  canDraw,
  canMulligan,
  cryptoRandomInt,
  drawCard,
  isLandCard,
  landCount,
  newSampleHand,
  putOnBottom,
  sampleHandCopies,
  takeMulligan,
  type RandomInt,
  type SampleHandCard,
  type SampleHandState
} from "./sampleHand";
import { VaultCardImage } from "./VaultCardPresentation";
import type { VaultCardSummary } from "./vaultDeckBuilderTypes";

export interface SampleHandDialogProps {
  // The deck's cards as they are in the workspace, unsaved changes included: one entry per copy.
  cards: readonly VaultCardSummary[];
  deckName: string;
  onClose: () => void;
  // Tests pass a fixed sequence; the dialog shuffles with the browser's crypto otherwise.
  randomInt?: RandomInt;
}

type SampleHandView = "hand" | "odds";

function cardCountLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function SampleHandDialog({ cards, deckName, onClose, randomInt = cryptoRandomInt }: SampleHandDialogProps) {
  const headingId = useId();
  const [view, setView] = useState<SampleHandView>("hand");

  return (
    <ConfirmationDialog
      actions={
        <button className="button psl-vault-action-button" onClick={onClose} type="button">
          Close
        </button>
      }
      closeAriaLabel="Close sample hand"
      headingId={headingId}
      isOpen
      onClose={onClose}
      title={`Sample hand: ${deckName}`}
      wide
    >
      <p className="help">Uses the deck as it is now, unsaved changes included. Nothing is saved.</p>
      <div aria-label="Sample hand view" className="psl-sample-hand-views" role="group">
        <button
          aria-pressed={view === "hand"}
          className="button psl-vault-toolbar-button"
          onClick={() => setView("hand")}
          type="button"
        >
          Sample hand
        </button>
        <button
          aria-pressed={view === "odds"}
          className="button psl-vault-toolbar-button"
          onClick={() => setView("odds")}
          type="button"
        >
          Odds
        </button>
      </div>
      {/* Both stay mounted, so switching to Odds and back keeps the hand in progress. */}
      <div hidden={view !== "hand"}>
        <SampleHandView cards={cards} randomInt={randomInt} />
      </div>
      <div hidden={view !== "odds"}>
        <DeckOddsView cards={cards} />
      </div>
    </ConfirmationDialog>
  );
}

function SampleHandView({ cards, randomInt }: { cards: readonly VaultCardSummary[]; randomInt: RandomInt }) {
  const copies = useMemo(() => sampleHandCopies(cards), [cards]);
  const [state, setState] = useState<SampleHandState>(() => newSampleHand(copies, randomInt));
  const [bottomChoices, setBottomChoices] = useState<string[]>([]);
  // Read out by screen readers after each action; the hand itself is not a live region.
  const [announcement, setAnnouncement] = useState("");

  const isChoosingBottom = state.bottomCount > 0;
  const handLands = landCount(state.hand);

  function startNewHand() {
    const next = newSampleHand(copies, randomInt);
    setState(next);
    setBottomChoices([]);
    setAnnouncement(`New hand: ${cardCountLabel(next.hand.length, "card")}, ${cardCountLabel(landCount(next.hand), "land")}.`);
  }

  function mulligan() {
    const next = takeMulligan(state, randomInt);
    setState(next);
    setBottomChoices([]);
    setAnnouncement(
      `Mulligan to ${next.hand.length - next.bottomCount}. Choose ${cardCountLabel(next.bottomCount, "card")} to put on the bottom.`
    );
  }

  function toggleBottomChoice(card: SampleHandCard) {
    setBottomChoices((choices) =>
      choices.includes(card.copyId)
        ? choices.filter((copyId) => copyId !== card.copyId)
        : choices.length < state.bottomCount
          ? [...choices, card.copyId]
          : choices
    );
  }

  function confirmBottom() {
    const next = putOnBottom(state, bottomChoices);
    if (next === state) {
      return;
    }
    setState(next);
    setBottomChoices([]);
    setAnnouncement(`Kept ${cardCountLabel(next.hand.length, "card")}, ${cardCountLabel(landCount(next.hand), "land")}.`);
  }

  function draw() {
    const next = drawCard(state);
    const drawn = next.hand.at(-1);
    setState(next);
    if (drawn && next !== state) {
      setAnnouncement(`Drew ${drawn.card.name}.`);
    }
  }

  return (
    <div className="psl-sample-hand">
      <ul aria-label="Hand status" className="psl-sample-hand-status" role="list">
        <li>{cardCountLabel(state.mulligans, "mulligan")}</li>
        <li>
          {cardCountLabel(state.hand.length, "card")} in hand, {cardCountLabel(handLands, "land")}
        </li>
        {state.drawnCount > 0 ? <li>{cardCountLabel(state.drawnCount, "card")} drawn</li> : null}
        <li>{cardCountLabel(state.library.length, "card")} in library</li>
      </ul>
      {isChoosingBottom ? (
        <p className="psl-sample-hand-prompt">
          Mulligan to {OPENING_HAND_SIZE - state.mulligans}: choose{" "}
          {cardCountLabel(state.bottomCount, "card")} to put on the bottom ({bottomChoices.length} of{" "}
          {state.bottomCount} chosen).
        </p>
      ) : null}
      <ul aria-label="Hand" className="psl-sample-hand-cards" role="list">
        {state.hand.map((handCard) => {
          const chosen = bottomChoices.includes(handCard.copyId);
          const image = <VaultCardImage card={handCard.card} className="psl-sample-hand-card-image" />;
          return (
            <li className="psl-sample-hand-card" key={handCard.copyId}>
              {isChoosingBottom ? (
                <button
                  aria-label={`Put ${handCard.card.name} on the bottom`}
                  aria-pressed={chosen}
                  className="psl-sample-hand-card-choice"
                  onClick={() => toggleBottomChoice(handCard)}
                  type="button"
                >
                  {image}
                  {chosen ? (
                    <span aria-hidden="true" className="psl-sample-hand-card-badge">
                      Bottom
                    </span>
                  ) : null}
                </button>
              ) : (
                image
              )}
              <span aria-hidden="true" className="psl-sample-hand-card-name">
                {handCard.card.name}
              </span>
            </li>
          );
        })}
      </ul>
      <div aria-label="Hand actions" className="psl-sample-hand-actions" role="group">
        {isChoosingBottom ? (
          <button
            className="button psl-vault-toolbar-button"
            disabled={bottomChoices.length !== state.bottomCount}
            onClick={confirmBottom}
            type="button"
          >
            <ArrowDownToLine aria-hidden="true" size={15} />
            <span>Put on bottom</span>
          </button>
        ) : null}
        <button className="button psl-vault-toolbar-button" onClick={startNewHand} type="button">
          <Shuffle aria-hidden="true" size={15} />
          <span>New hand</span>
        </button>
        <button className="button psl-vault-toolbar-button" disabled={!canMulligan(state)} onClick={mulligan} type="button">
          <RotateCcw aria-hidden="true" size={15} />
          <span>Mulligan</span>
        </button>
        <button className="button psl-vault-toolbar-button" disabled={!canDraw(state)} onClick={draw} type="button">
          <Hand aria-hidden="true" size={15} />
          <span>Draw a card</span>
        </button>
      </div>
      <p aria-live="polite" className="is-sr-only">
        {announcement}
      </p>
    </div>
  );
}

interface NamedCardCount {
  copies: number;
  isLand: boolean;
  name: string;
}

// Copies count by name, so printings of the same card count together.
function cardCountsByName(cards: readonly VaultCardSummary[]): NamedCardCount[] {
  const counts = new Map<string, NamedCardCount>();
  for (const card of cards) {
    const entry = counts.get(card.name);
    if (entry) {
      entry.copies += 1;
    } else {
      counts.set(card.name, { copies: 1, isLand: isLandCard(card), name: card.name });
    }
  }
  return [...counts.values()].sort((first, second) => first.name.localeCompare(second.name));
}

function DeckOddsView({ cards }: { cards: readonly VaultCardSummary[] }) {
  const cardSelectId = useId();
  const deckSize = cards.length;
  const lands = useMemo(() => cards.filter(isLandCard).length, [cards]);
  const namedCounts = useMemo(() => cardCountsByName(cards), [cards]);
  // Opens on the first spell, the more useful question; a deck of only lands opens on its first land.
  const [chosenName, setChosenName] = useState(
    () => (namedCounts.find((entry) => !entry.isLand) ?? namedCounts[0])?.name ?? ""
  );
  const chosen = namedCounts.find((entry) => entry.name === chosenName);

  return (
    <div className="psl-sample-hand-odds">
      <p className="help">
        {cardCountLabel(deckSize, "card")}, {cardCountLabel(lands, "land")}. The odds assume you keep your opening{" "}
        {OPENING_HAND_SIZE}. On the play you draw no card on turn 1.
      </p>
      <div className="psl-sample-hand-odds-tables">
        <table className="table psl-sample-hand-table">
          <caption>Lands in the opening hand</caption>
          <thead>
            <tr>
              <th scope="col">Lands</th>
              <th scope="col">Chance</th>
            </tr>
          </thead>
          <tbody>
            {openingHandLandOdds(deckSize, lands).map((row) => (
              <tr key={row.lands}>
                <th scope="row">{row.lands}</th>
                <td>{formatChance(row.chance)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Average</th>
              <td>{averageOpeningHandLands(deckSize, lands).toFixed(1)}</td>
            </tr>
          </tfoot>
        </table>
        <TurnOddsTable caption="Land drops: a land every turn so far" rows={landDropOdds(deckSize, lands)} />
        <div className="psl-sample-hand-card-odds">
          <div className="field">
            <label className="label" htmlFor={cardSelectId}>
              Card
            </label>
            <div className="select">
              <select id={cardSelectId} onChange={(event) => setChosenName(event.target.value)} value={chosenName}>
                {namedCounts.map((entry) => (
                  <option key={entry.name} value={entry.name}>
                    {entry.name} ({entry.copies})
                  </option>
                ))}
              </select>
            </div>
          </div>
          {chosen ? (
            <TurnOddsTable
              caption={`At least one ${chosen.name}`}
              rows={cardByTurnOdds(deckSize, chosen.copies)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function TurnOddsTable({ caption, rows }: { caption: string; rows: readonly TurnChance[] }) {
  return (
    <table className="table psl-sample-hand-table">
      <caption>{caption}</caption>
      <thead>
        <tr>
          <th scope="col">By turn</th>
          <th scope="col">On the play</th>
          <th scope="col">On the draw</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.turn}>
            <th scope="row">{row.turn}</th>
            <td>{formatChance(row.onThePlay)}</td>
            <td>{formatChance(row.onTheDraw)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
