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
  onSaved: () => void;
  // Reloads the owner's pool after a save from a count that changed since it loaded (#970).
  onStale: () => void;
}) {
  const finishes = availableFinishes(card.finishes);
  const [finish, setFinish] = useState<CardFinish>(finishes[0] ?? "nonfoil");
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
  const quantity = typedQuantity ?? (pool ? String(heldQuantity) : "");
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

    setLocalError(null);
    const expectedQuantity = draftBase ?? heldQuantity;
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
          // The page says "Quantity saved." and reloads the owner's pool, which every box reads.
          onSaved();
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
          // A draft's first keystroke keeps the count it started from.
          setDraftBase((base) => base ?? heldQuantity);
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
  seasonId,
  weekNumber
}: {
  card: CardSearchItem;
  // The pool row the server answered with: the owner's new total for the printing and finish.
  onAdjusted: (entry: CardPoolEntry) => void;
  ownerName: string;
  ownerUserId: string;
  seasonId: string;
  // The stored week: 1 is Pre-Week 1.
  weekNumber: number;
}) {
  const finishes = availableFinishes(card.finishes);
  const [finish, setFinish] = useState<CardFinish>(finishes[0] ?? "nonfoil");
  const [typedDelta, setTypedDelta] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction({ hasQuietCancel: true });
  const quantityDelta = Number(typedDelta);

  if (finishes.length === 0) {
    return null;
  }

  function handleAdjust(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!Number.isInteger(quantityDelta) || quantityDelta === 0) {
      setLocalError("Quantity change must be a whole number other than 0.");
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
      <FinishField card={card} finish={finish} finishes={finishes} onChange={setFinish} />

      <input
        aria-label={`Quantity change for ${card.name}`}
        className="input is-small"
        onChange={(event) => setTypedDelta(event.target.value)}
        placeholder="Change"
        step={1}
        type="number"
        value={typedDelta}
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

function formatFinish(finish: CardFinish): string {
  return finish.charAt(0).toUpperCase() + finish.slice(1);
}

function safeVaultError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}
