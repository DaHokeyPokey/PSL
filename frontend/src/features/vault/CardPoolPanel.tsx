import { Eye, Save } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";

import { CardSearchItem } from "../../api/cards";
import { ApiClientError } from "../../api/client";
import { LeagueMember } from "../../api/leagues";
import {
  CardFinish,
  CardPoolDetail,
  CardPoolEntry,
  loadCardPool,
  updateCardPoolEntry
} from "../../api/vault";

export function CardPoolPanel({
  currentUserId,
  leagueId,
  members,
  reloadKey
}: {
  currentUserId: string | null;
  leagueId: string;
  members: LeagueMember[];
  reloadKey: number;
}) {
  const [selectedOwnerId, setSelectedOwnerId] = useState(currentUserId ?? "");
  const [pool, setPool] = useState<CardPoolDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoadingPool, setIsLoadingPool] = useState(false);

  useEffect(() => {
    if (!selectedOwnerId) {
      setSelectedOwnerId(currentUserId ?? members[0]?.user.id ?? "");
    }
  }, [currentUserId, members, selectedOwnerId]);

  useEffect(() => {
    if (!currentUserId || reloadKey === 0) {
      return;
    }

    setSelectedOwnerId(currentUserId);
    void loadPoolForOwner(currentUserId);
  }, [currentUserId, reloadKey]);

  async function handleViewPool(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await loadPoolForOwner(selectedOwnerId);
  }

  async function loadPoolForOwner(ownerUserId: string) {
    if (!ownerUserId) {
      setError("Select a league member first.");
      return;
    }

    setError(null);
    setIsLoadingPool(true);
    try {
      setPool(await loadCardPool({ leagueId, ownerUserId }));
    } catch (caught) {
      setError(safeVaultError(caught, "We could not load this card pool."));
    } finally {
      setIsLoadingPool(false);
    }
  }

  return (
    <section className="box psl-tool-panel" aria-labelledby="card-pools-heading">
      <div className="psl-section-header">
        <div>
          <h2 className="title is-5" id="card-pools-heading">
            Card pools
          </h2>
          <p className="subtitle is-6">League member pools</p>
        </div>
      </div>

      <form className="psl-inline-search" onSubmit={handleViewPool}>
        <div className="field is-flex-grow-1">
          <label className="label" htmlFor="card-pool-owner">
            Pool owner
          </label>
          <div className="control">
            <div className="select is-fullwidth">
              <select
                id="card-pool-owner"
                onChange={(event) => setSelectedOwnerId(event.target.value)}
                value={selectedOwnerId}
              >
                {members.map((member) => (
                  <option key={member.user.id} value={member.user.id}>
                    {member.user.displayName ?? member.user.username}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
        <div className="field psl-inline-search-action">
          <button className="button is-light" disabled={isLoadingPool} type="submit">
            <Eye aria-hidden="true" size={18} />
            <span>{isLoadingPool ? "Loading pool" : "View pool"}</span>
          </button>
        </div>
      </form>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      <CardPoolResults pool={pool} />
    </section>
  );
}

export function SelectedSetQuantityControls({
  card,
  leagueId,
  onError,
  onSaved
}: {
  card: CardSearchItem;
  leagueId: string;
  onError: (message: string) => void;
  onSaved: () => void;
}) {
  const finishes = availableFinishes(card.finishes);
  const [finish, setFinish] = useState<CardFinish>(finishes[0] ?? "nonfoil");
  const [quantity, setQuantity] = useState("0");
  const [localError, setLocalError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  if (finishes.length === 0) {
    return null;
  }

  async function handleSaveQuantity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsedQuantity = Number(quantity);
    if (!Number.isInteger(parsedQuantity) || parsedQuantity < 0) {
      setLocalError("Quantity must be a whole number zero or greater.");
      return;
    }

    setLocalError(null);
    setIsSaving(true);
    try {
      const entry = await updateCardPoolEntry({
        cardPrintingId: card.id,
        finish,
        leagueId,
        quantity: parsedQuantity
      });
      setFinish(entry.finish);
      setQuantity(String(entry.quantity));
      onSaved();
    } catch (caught) {
      onError(safeVaultError(caught, "We could not save this quantity."));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <form className="psl-card-pool-controls" onSubmit={handleSaveQuantity}>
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

function CardPoolResults({ pool }: { pool: CardPoolDetail | null }) {
  if (pool === null) {
    return <p className="has-text-grey">Select a league member to view their pool.</p>;
  }

  const ownerLabel = pool.owner.displayName ?? pool.owner.username;
  if (pool.items.length === 0) {
    return (
      <div>
        <h3 className="title is-6">{ownerLabel} pool</h3>
        <div className="notification is-light">No cards in this pool yet.</div>
      </div>
    );
  }

  return (
    <div className="psl-card-pool-list">
      <h3 className="title is-6">{ownerLabel} pool</h3>
      {pool.items.map((entry) => (
        <article className="psl-card-result" key={entry.id}>
          <CardPoolImage entry={entry} />
          <div>
            <h4 className="title is-6">{entry.card.name}</h4>
            <p className="subtitle is-7">
              {entry.card.set.name} ({entry.card.set.code.toUpperCase()}) #
              {entry.card.collectorNumber}
            </p>
            {entry.card.typeLine ? <p>{entry.card.typeLine}</p> : null}
            {entry.card.oracleText ? (
              <p className="is-size-7">{entry.card.oracleText}</p>
            ) : null}
            <div className="tags mt-2">
              {entry.card.manaCost ? (
                <span className="tag is-light">{entry.card.manaCost}</span>
              ) : null}
              {entry.card.rarity ? (
                <span className="tag is-info is-light">{entry.card.rarity}</span>
              ) : null}
              <span className="tag is-success is-light">
                {entry.finish} x{entry.quantity}
              </span>
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

function CardPoolImage({ entry }: { entry: CardPoolEntry }) {
  const imageUrl = imageUri(entry, "small") ?? imageUri(entry, "normal");
  if (!imageUrl) {
    return <div className="psl-card-thumb psl-card-thumb-empty" aria-hidden="true" />;
  }

  return <img alt="" className="psl-card-thumb" loading="lazy" src={imageUrl} />;
}

function availableFinishes(finishes: string[]): CardFinish[] {
  return finishes.filter((finish): finish is CardFinish =>
    finish === "etched" || finish === "foil" || finish === "nonfoil"
  );
}

function formatFinish(finish: CardFinish): string {
  return finish.charAt(0).toUpperCase() + finish.slice(1);
}

function imageUri(entry: CardPoolEntry, key: string): string | null {
  const value = entry.card.imageUris[key];
  return typeof value === "string" ? value : null;
}

function safeVaultError(error: unknown, fallback: string): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return fallback;
}
