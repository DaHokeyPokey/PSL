import { FormEvent, useState } from "react";

import { CardSearchItem } from "../../api/cards";
import { ApiClientError } from "../../api/client";
import { CardFinish, CardPoolEntry, recordCommissionerWeeklyAdjustment, updateCardPoolEntry } from "../../api/vault";
import { useConfirmAction } from "../../components/useConfirmAction";
import { weeklyAddWeekLabel } from "../seasons/weeklyAddWeeks";

export function SelectedSetQuantityControls({
  card,
  ownerUserId,
  pool,
  seasonId,
  onSaved,
  onStale
}: {
  card: CardSearchItem;
  ownerUserId?: string;
  // The owner's pool; null while it loads.
  pool: CardPoolEntry[] | null;
  seasonId: string;
  // The pool row the server answered with: the owner's new count for the printing and finish.
  onSaved: (entry: CardPoolEntry) => void;
  // Reloads the owner's pool after a save from a count that changed since it loaded (#970).
  onStale: () => void;
}) {
  const listedFinishes = availableFinishes(card.finishes);
  const finishes = [...listedFinishes, ...heldDroppedFinishes(card, pool, listedFinishes)];
  const [chosenFinish, setFinish] = useState<CardFinish>(finishes[0] ?? "nonfoil");
  const finish = offeredFinish(chosenFinish, finishes);
  // What was typed; null shows the owner's current count for the finish (#548).
  const [typedQuantity, setTypedQuantity] = useState<string | null>(null);
  // The count the typed draft started from, which its save says it saw (#970). A reload set off by another row never
  // moves it under the draft; null with no draft.
  const [draftBase, setDraftBase] = useState<number | null>(null);
  const [savedFinish, setSavedFinish] = useState(finish);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction({ hasQuietCancel: true });
  // The save sets the stored copies, so an included basic land (never stored, #333) counts 0.
  const heldEntry = pool?.find(
    (entry) => entry.card.id === card.id && entry.finish === finish && !entry.includedBasicLand
  );
  const heldQuantity = heldEntry?.quantity ?? 0;
  // A count typed for a finish no longer offered doesn't carry over to the one shown instead.
  const quantity = (finish === chosenFinish ? typedQuantity : null) ?? (pool ? String(heldQuantity) : "");
  // The count a save from this box says it saw: its draft's base, which belongs to the finish it was typed for (#970).
  const expectedQuantity = (finish === chosenFinish ? draftBase : null) ?? heldQuantity;
  // Until the pool loads there is no count to start a draft from or send (#970).
  const isLoading = pool === null;

  if (finishes.length === 0) {
    return null;
  }

  function handleSaveQuantity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isLoading) {
      return;
    }
    if (quantity === "") {
      setLocalError("Enter a quantity.");
      return;
    }
    const parsedQuantity = Number(quantity);
    if (!Number.isInteger(parsedQuantity) || parsedQuantity < 0) {
      setLocalError("Quantity must be a whole number zero or greater.");
      return;
    }
    if (!listedFinishes.includes(finish) && parsedQuantity > heldQuantity) {
      setLocalError(droppedFinishError(card, finish));
      return;
    }

    setLocalError(null);
    // Saving confirms first; an error stays in the confirm step (#361).
    confirmAction({
      confirmLabel: "Save quantity",
      message: `Set ${card.name} (${formatFinish(finish)}) to ${parsedQuantity} in this season pool?`,
      run: async () => {
        setIsSaving(true);
        try {
          const entry = await updateCardPoolEntry({
            cardPrintingId: card.id,
            expectedQuantity,
            finish,
            ownerUserId,
            seasonId,
            quantity: parsedQuantity
          });
          setFinish(entry.finish);
          // The saved count is what the next save from this box started from.
          setTypedQuantity(String(entry.quantity));
          setDraftBase(entry.quantity);
          setSavedFinish(entry.finish);
          // The page puts the new count in the owner's pool, says "Quantity saved." and reloads the pool.
          onSaved(entry);
          return null;
        } catch (caught) {
          // A stale tab tried to edit the user's own pool: put the form back without an error.
          if (caught instanceof ApiClientError && caught.code === "card_pool_player_edit_not_allowed") {
            setFinish(savedFinish);
            setTypedQuantity(null);
            setDraftBase(null);
            return null;
          }
          // Changed since the pool loaded (#970): the box shows the reloaded count, with why nothing saved.
          if (caught instanceof ApiClientError && caught.code === "card_pool_entry_stale") {
            setTypedQuantity(null);
            setDraftBase(null);
            setLocalError(caught.userMessage);
            onStale();
            return null;
          }
          throw new Error(safeVaultError(caught, "We could not save this quantity."));
        } finally {
          setIsSaving(false);
        }
      },
      title: "Save card quantity"
    });
  }

  return (
    <form className="psl-commissioner-pool-controls" onSubmit={handleSaveQuantity}>
      {confirmElements}
      <FinishField
        card={card}
        finish={finish}
        finishes={finishes}
        onChange={(nextFinish) => {
          setFinish(nextFinish);
          setTypedQuantity(null);
          setDraftBase(null);
        }}
      />

      <input
        aria-label={`Quantity for ${card.name}`}
        className="input is-small"
        disabled={isLoading}
        min={0}
        onChange={(event) => {
          // Typing keeps the finish shown, also when it stands in for one no longer offered.
          setFinish(finish);
          // A draft's first keystroke keeps the count it started from; a stand-in finish starts a new draft.
          setDraftBase(expectedQuantity);
          setTypedQuantity(event.target.value);
        }}
        step={1}
        type="number"
        value={quantity}
      />

      {localError ? <p className="help is-danger">{localError}</p> : null}

      <button
        aria-label={`Save ${card.name} quantity`}
        className="button is-small"
        disabled={isSaving || isLoading}
        type="submit"
      >
        {isSaving ? "Saving" : "Save"}
      </button>
    </form>
  );
}

// Adjust a Weekly Add (#731): a signed change to one finish of a card in another player's Weekly Add for a week.
// The server's rules decide; a refusal stays in the confirm step with its message.
export function WeeklyAddAdjustmentControls({
  card,
  onAdjusted,
  ownerName,
  ownerUserId,
  pool,
  seasonId,
  weekNumber
}: {
  card: CardSearchItem;
  // The pool row the server answered with: the owner's new total for the printing and finish.
  onAdjusted: (entry: CardPoolEntry) => void;
  ownerName: string;
  ownerUserId: string;
  // The owner's pool; null while it loads.
  pool: CardPoolEntry[] | null;
  seasonId: string;
  // The stored week: 1 is Pre-Week 1.
  weekNumber: number;
}) {
  const listedFinishes = availableFinishes(card.finishes);
  const finishes = [...listedFinishes, ...heldDroppedFinishes(card, pool, listedFinishes)];
  const [chosenFinish, setFinish] = useState<CardFinish>(finishes[0] ?? "nonfoil");
  const finish = offeredFinish(chosenFinish, finishes);
  const [typedDelta, setTypedDelta] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction({ hasQuietCancel: true });
  // A change typed for a finish no longer offered doesn't carry over to the one shown instead.
  const delta = finish === chosenFinish ? typedDelta : "";
  const quantityDelta = Number(delta);

  if (finishes.length === 0) {
    return null;
  }

  function handleAdjust(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!Number.isInteger(quantityDelta) || quantityDelta === 0) {
      setLocalError("Quantity change must be a whole number other than 0.");
      return;
    }
    if (!listedFinishes.includes(finish) && quantityDelta > 0) {
      setLocalError(droppedFinishError(card, finish));
      return;
    }

    setLocalError(null);
    const signedDelta = quantityDelta > 0 ? `+${quantityDelta}` : String(quantityDelta);
    const week = weeklyAddWeekLabel(weekNumber);
    confirmAction({
      confirmLabel: "Adjust",
      message: `Adjust ${card.name} (${formatFinish(finish)}) by ${signedDelta} in ${ownerName}'s ${week}?`,
      run: async () => {
        setIsSaving(true);
        try {
          const entry = await recordCommissionerWeeklyAdjustment({
            cardPrintingId: card.id,
            finish,
            ownerUserId,
            quantityDelta,
            seasonId,
            weekNumber
          });
          setTypedDelta("");
          // The page puts the new total in the owner's pool, says "Weekly Add adjusted." and reloads the pool.
          onAdjusted(entry);
          return null;
        } catch (caught) {
          throw new Error(safeVaultError(caught, "We could not adjust this Weekly Add."));
        } finally {
          setIsSaving(false);
        }
      },
      title: "Adjust a Weekly Add"
    });
  }

  return (
    <form className="psl-commissioner-pool-controls" onSubmit={handleAdjust}>
      {confirmElements}
      <FinishField
        card={card}
        finish={finish}
        finishes={finishes}
        onChange={(nextFinish) => {
          // A picked finish keeps the change shown, never one hidden with a finish no longer offered.
          setTypedDelta(delta);
          setFinish(nextFinish);
        }}
      />

      <input
        aria-label={`Quantity change for ${card.name}`}
        className="input is-small"
        onChange={(event) => {
          // Typing keeps the finish shown, also when it stands in for one no longer offered.
          setFinish(finish);
          setTypedDelta(event.target.value);
        }}
        placeholder="Change"
        step={1}
        type="number"
        value={delta}
      />

      {localError ? <p className="help is-danger">{localError}</p> : null}

      <button
        aria-label={`Adjust ${card.name}`}
        className="button is-small"
        disabled={isSaving || quantityDelta === 0}
        type="submit"
      >
        {isSaving ? "Adjusting" : "Adjust"}
      </button>
    </form>
  );
}

function FinishField({
  card,
  finish,
  finishes,
  onChange
}: {
  card: CardSearchItem;
  finish: CardFinish;
  finishes: CardFinish[];
  onChange: (finish: CardFinish) => void;
}) {
  return (
    <div className="select is-small is-fullwidth">
      <select
        aria-label={`Finish for ${card.name}`}
        onChange={(event) => onChange(event.target.value as CardFinish)}
        value={finish}
      >
        {finishes.map((finishOption) => (
          <option key={finishOption} value={finishOption}>
            {formatFinish(finishOption)}
          </option>
        ))}
      </select>
    </div>
  );
}

function availableFinishes(finishes: string[]): CardFinish[] {
  return finishes.filter((finish): finish is CardFinish =>
    finish === "etched" || finish === "foil" || finish === "nonfoil"
  );
}

// A finish a later card sync dropped from the printing while the owner still holds stored copies in it (#920).
// Those copies can go down, never up; the server refuses adding any. An included basic land is never stored.
function heldDroppedFinishes(card: CardSearchItem, pool: CardPoolEntry[] | null, listed: CardFinish[]): CardFinish[] {
  return (pool ?? [])
    .filter(
      (entry) =>
        entry.card.id === card.id && entry.quantity > 0 && !entry.includedBasicLand && !listed.includes(entry.finish)
    )
    .map((entry) => entry.finish);
}

// The chosen finish, or the first one offered once a reloaded pool no longer holds it.
function offeredFinish(chosen: CardFinish, finishes: CardFinish[]): CardFinish {
  return finishes.includes(chosen) ? chosen : (finishes[0] ?? chosen);
}

function droppedFinishError(card: CardSearchItem, finish: CardFinish): string {
  return `${card.name} no longer comes in ${formatFinish(finish)}, so its copies can only go down.`;
}

function formatFinish(finish: CardFinish): string {
  return finish.charAt(0).toUpperCase() + finish.slice(1);
}

function safeVaultError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}
