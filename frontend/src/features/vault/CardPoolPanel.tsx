import { Save } from "lucide-react";
import { FormEvent, useState } from "react";

import { CardSearchItem } from "../../api/cards";
import { ApiClientError } from "../../api/client";
import { CardFinish, CardPoolEntry, updateCardPoolEntry } from "../../api/vault";
import { useConfirmAction } from "../../components/useConfirmAction";

export function SelectedSetQuantityControls({
  card,
  ownerUserId,
  pool,
  seasonId,
  onSaved
}: {
  card: CardSearchItem;
  ownerUserId?: string;
  // The owner's pool; null while it loads.
  pool: CardPoolEntry[] | null;
  seasonId: string;
  onSaved: () => void;
}) {
  const finishes = availableFinishes(card.finishes);
  const [finish, setFinish] = useState<CardFinish>(finishes[0] ?? "nonfoil");
  // What was typed; null shows the owner's current count for the finish (#548).
  const [typedQuantity, setTypedQuantity] = useState<string | null>(null);
  const [savedFinish, setSavedFinish] = useState(finish);
  const [localError, setLocalError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();
  // The save sets the stored copies, so an included basic land (never stored, #333) counts 0.
  const heldEntry = pool?.find(
    (entry) => entry.card.id === card.id && entry.finish === finish && !entry.includedBasicLand
  );
  const quantity = typedQuantity ?? (pool ? String(heldEntry?.quantity ?? 0) : "");

  if (finishes.length === 0) {
    return null;
  }

  function handleSaveQuantity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
    // Saving confirms first; an error stays in the confirm step (#361).
    confirmAction({
      confirmLabel: "Save quantity",
      message: `Set ${card.name} (${formatFinish(finish)}) to ${parsedQuantity} in this season pool?`,
      run: async () => {
        setIsSaving(true);
        try {
          const entry = await updateCardPoolEntry({
            cardPrintingId: card.id,
            finish,
            ownerUserId,
            seasonId,
            quantity: parsedQuantity
          });
          setFinish(entry.finish);
          setTypedQuantity(String(entry.quantity));
          setSavedFinish(entry.finish);
          // The page says "Quantity saved." and reloads the owner's pool, which every box reads.
          onSaved();
          return null;
        } catch (caught) {
          // A stale tab tried to edit the user's own pool: put the form back without an error.
          if (caught instanceof ApiClientError && caught.code === "card_pool_player_edit_not_allowed") {
            setFinish(savedFinish);
            setTypedQuantity(null);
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
    <form className="psl-card-pool-controls" onSubmit={handleSaveQuantity}>
      {confirmElements}
      <div className="field">
        <label className="label is-size-7" htmlFor={`finish-${card.id}`}>
          Finish for {card.name}
        </label>
        <div className="control">
          <div className="select is-small is-fullwidth">
            <select
              id={`finish-${card.id}`}
              onChange={(event) => {
                setFinish(event.target.value as CardFinish);
                setTypedQuantity(null);
              }}
              value={finish}
            >
              {finishes.map((finishOption) => (
                <option key={finishOption} value={finishOption}>
                  {formatFinish(finishOption)}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div className="field">
        <label className="label is-size-7" htmlFor={`quantity-${card.id}`}>
          Quantity for {card.name}
        </label>
        <input
          className="input is-small"
          id={`quantity-${card.id}`}
          min={0}
          onChange={(event) => setTypedQuantity(event.target.value)}
          step={1}
          type="number"
          value={quantity}
        />
      </div>

      {localError ? <p className="help is-danger">{localError}</p> : null}

      <button className="button is-small is-primary" disabled={isSaving} type="submit">
        <Save aria-hidden="true" size={16} />
        <span>{isSaving ? "Saving quantity" : `Save ${card.name} quantity`}</span>
      </button>
    </form>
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
