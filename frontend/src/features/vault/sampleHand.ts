import { cardTypeTags } from "./VaultCardPresentation";
import type { VaultCardSummary } from "./vaultDeckBuilderTypes";

// A sample hand of the open deck (#662): shuffle, draw 7, London mulligan, draw more.
// Runs in the browser only; nothing here is sent or saved.

export const OPENING_HAND_SIZE = 7;

// One copy of a card in the shuffled deck. copyId tells apart copies of the same card.
export interface SampleHandCard {
  card: VaultCardSummary;
  copyId: string;
}

export interface SampleHandState {
  // Cards still to put on the bottom after a mulligan; Draw is off until they are chosen.
  bottomCount: number;
  // Cards drawn after the opening hand.
  drawnCount: number;
  hand: readonly SampleHandCard[];
  // Index 0 is the top of the library.
  library: readonly SampleHandCard[];
  mulligans: number;
}

// A whole number from 0 up to, not including, maxExclusive.
export type RandomInt = (maxExclusive: number) => number;

// Unbiased: values in the uneven top part of the 32-bit range are drawn again.
export function cryptoRandomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > 2 ** 32) {
    throw new RangeError(`maxExclusive must be a whole number from 1 to 2^32, not ${maxExclusive}`);
  }
  const range = 2 ** 32;
  const limit = range - (range % maxExclusive);
  const value = new Uint32Array(1);
  do {
    crypto.getRandomValues(value);
  } while (value[0]! >= limit);
  return value[0]! % maxExclusive;
}

// Fisher-Yates: every order is equally likely. Returns a new array.
export function shuffleCards<T>(items: readonly T[], randomInt: RandomInt = cryptoRandomInt): T[] {
  const shuffled = [...items];
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [shuffled[index], shuffled[swap]] = [shuffled[swap]!, shuffled[index]!];
  }
  return shuffled;
}

export function sampleHandCopies(cards: readonly VaultCardSummary[]): SampleHandCard[] {
  return cards.map((card, index) => ({ card, copyId: `copy-${index}` }));
}

// Lands are cards whose front face is a Land: the rule the composition chart uses.
export function isLandCard(card: Pick<VaultCardSummary, "typeLine">): boolean {
  return cardTypeTags(card.typeLine.split("//")[0] ?? null).includes("Land");
}

export function landCount(cards: readonly SampleHandCard[]): number {
  return cards.filter(({ card }) => isLandCard(card)).length;
}

// Shuffles every copy and draws an opening hand. After a mulligan, one card goes on the bottom per mulligan.
export function newSampleHand(
  copies: readonly SampleHandCard[],
  randomInt: RandomInt = cryptoRandomInt,
  mulligans = 0
): SampleHandState {
  const shuffled = shuffleCards(copies, randomInt);
  const hand = shuffled.slice(0, OPENING_HAND_SIZE);
  return {
    bottomCount: Math.min(mulligans, hand.length),
    drawnCount: 0,
    hand,
    library: shuffled.slice(OPENING_HAND_SIZE),
    mulligans
  };
}

// Keeps at least one card: the last mulligan allowed leaves a hand of one.
export function canMulligan(state: SampleHandState): boolean {
  const deckSize = state.hand.length + state.library.length;
  return deckSize > 0 && state.mulligans < OPENING_HAND_SIZE - 1;
}

// London mulligan: every card goes back, the deck is shuffled, and 7 are drawn again.
export function takeMulligan(state: SampleHandState, randomInt: RandomInt = cryptoRandomInt): SampleHandState {
  if (!canMulligan(state)) {
    return state;
  }
  return newSampleHand([...state.hand, ...state.library], randomInt, state.mulligans + 1);
}

// Moves exactly bottomCount hand cards to the bottom of the library, in the order chosen.
// Any other choice leaves the state as it was.
export function putOnBottom(state: SampleHandState, copyIds: readonly string[]): SampleHandState {
  const chosen = new Set(copyIds);
  if (state.bottomCount === 0 || chosen.size !== copyIds.length || chosen.size !== state.bottomCount) {
    return state;
  }
  const handIds = new Set(state.hand.map(({ copyId }) => copyId));
  if (copyIds.some((copyId) => !handIds.has(copyId))) {
    return state;
  }
  const bottom = copyIds.map((copyId) => state.hand.find((card) => card.copyId === copyId)!);
  return {
    ...state,
    bottomCount: 0,
    hand: state.hand.filter(({ copyId }) => !chosen.has(copyId)),
    library: [...state.library, ...bottom]
  };
}

export function canDraw(state: SampleHandState): boolean {
  return state.bottomCount === 0 && state.library.length > 0;
}

export function drawCard(state: SampleHandState): SampleHandState {
  if (!canDraw(state)) {
    return state;
  }
  const [top, ...rest] = state.library;
  return { ...state, drawnCount: state.drawnCount + 1, hand: [...state.hand, top!], library: rest };
}
