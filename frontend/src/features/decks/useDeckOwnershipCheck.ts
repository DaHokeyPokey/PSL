import { useEffect, useMemo, useRef, useState } from "react";

import {
  checkProfileDeckOwnership,
  checkSeasonDeckOwnership,
  type DeckOwnershipCheck,
  type DeckOwnershipCheckCard
} from "../../api/decks";
import { ownershipCheckCardsFromDraft, type DeckDraftCard, type DeckOwnershipCheckStatus } from "./deckDrafts";

// A burst of edits sends one check.
export const OWNERSHIP_CHECK_DELAY_MS = 300;

interface OwnershipCheckState {
  answer: DeckOwnershipCheck | null;
  deckId: string | null;
  status: DeckOwnershipCheckStatus;
}

interface UseDeckOwnershipCheckOptions {
  /** The loaded deck's draft, or null while no deck is loaded. */
  cards: DeckDraftCard[] | null;
  deckId: string | null;
  /** Changes when the saved Vault or Season Pool changes, so the server's answer may too. */
  ownershipSource: unknown;
  /** Goes up when the pool changed on the server, even if its list here could not load. */
  reloadKey: number;
  /** The season of a season deck; null checks a profile deck. */
  seasonId: string | null;
}

/**
 * The server's ownership and copy-limit answer for the deck builder's draft (#495). It checks
 * against the current user's own Vault or Season Pool. The last answer for the deck stays while
 * a newer check is out, so the tags do not blink; only the latest check may change it.
 */
export function useDeckOwnershipCheck({
  cards,
  deckId,
  ownershipSource,
  reloadKey,
  seasonId
}: UseDeckOwnershipCheckOptions): { answer: DeckOwnershipCheck | null; status: DeckOwnershipCheckStatus } {
  const [check, setCheck] = useState<OwnershipCheckState>({ answer: null, deckId: null, status: null });
  const latestRequestRef = useRef(0);
  const draftKey = useMemo(
    () => (cards === null ? null : JSON.stringify(ownershipCheckCardsFromDraft(cards))),
    [cards]
  );

  useEffect(() => {
    if (deckId === null || draftKey === null) {
      return;
    }
    const request = latestRequestRef.current + 1;
    latestRequestRef.current = request;
    const draft = JSON.parse(draftKey) as DeckOwnershipCheckCard[];
    setCheck((current) => ({
      answer: current.deckId === deckId ? current.answer : null,
      deckId,
      status: "checking"
    }));
    const timer = window.setTimeout(() => {
      const checking = seasonId === null ? checkProfileDeckOwnership(draft) : checkSeasonDeckOwnership(seasonId, draft);
      checking.then(
        (answer) => {
          if (latestRequestRef.current === request) {
            setCheck({ answer, deckId, status: null });
          }
        },
        () => {
          if (latestRequestRef.current === request) {
            setCheck({ answer: null, deckId, status: "failed" });
          }
        }
      );
    }, OWNERSHIP_CHECK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [deckId, draftKey, ownershipSource, reloadKey, seasonId]);

  return check.deckId === deckId ? check : { answer: null, status: deckId === null ? null : "checking" };
}
