import { Save } from "lucide-react";
import { FormEvent, useState } from "react";

import { CardSearchItem } from "../../api/cards";
import { ApiClientError } from "../../api/client";
import { CardFinish, updateCardPoolEntry } from "../../api/vault";
import { useConfirmAction } from "../../components/useConfirmAction";

export function SelectedSetQuantityControls({
  card,
  ownerUserId,
  seasonId,
  onSaved
}: {
  card: CardSearchItem;
  ownerUserId?: string;
  seasonId: string;
  onSaved: () => void;
}) {
  const finishes = availableFinishes(card.finishes);
  const [finish, setFinish] = useState<CardFinish>(finishes[0] ?? "nonfoil");
  const [quantity, setQuantity] = useState("0");
  const [saved, setSaved] = useState({ finish, quantity });
  const [localError, setLocalError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();

  if (finishes.length === 0) {
    return null;
  }

  function handleSaveQuantity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
          setQuantity(String(entry.quantity));
          setSaved({ finish: entry.finish, quantity: String(entry.quantity) });
          // The page says "Quantity saved." and reloads the pool.
          onSaved();
          return null;
        } catch (caught) {
          // A stale tab tried to edit the user's own pool: put the form back without an error.
          if (caught instanceof ApiClientError && caught.code === "card_pool_player_edit_not_allowed") {
            setFinish(saved.finish);
            setQuantity(saved.quantity);
            return null;
          }
          throw new Error(quantityError(caught));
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
              onChange={(event) => setFinish(event.target.value as CardFinish)}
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
          onChange={(event) => setQuantity(event.target.value)}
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

// These pool rule messages are written for people; other 422s, like request validation, stay generic.
const QUANTITY_RULE_CODES = [
  "card_pool_copies_in_open_weekly_add",
  "season_archived",
  "card_printing_not_available",
  "card_not_in_selected_set",
  "finish_not_available"
];

function quantityError(error: unknown): string {
  const message =
    error instanceof ApiClientError && QUANTITY_RULE_CODES.includes(error.code ?? "") ? error.error?.message.trim() : "";
  return message || safeVaultError(error, "We could not save this quantity.");
}

function safeVaultError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}
