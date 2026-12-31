import type { CardSearchOrder, SearchPagination } from "../../api/cards";
import type { DeckCardSummary, ProfileDeckCollection, SeasonDeckMatch, SeasonDeckStats } from "../../api/decks";
import type { ProfileVaultSeasonHold } from "../../api/profile";
import type { CardFinish, CardPoolEntry } from "../../api/vault";
import type { VaultCardFilterName, VaultCardFilterSnapshot } from "./useVaultCardFilters";

export type VaultModule = "Search" | "Vault" | "Deck";
// A module in a page pane: the workspace's own, or on /vault the current season's Season Pool ("season:Vault")
// and Season Decks ("season:Deck") (#471).
export type VaultPaneModuleId = VaultModule | `season:${Exclude<VaultModule, "Search">}`;
// A module card on a pane's home, or a switch button in a module's header.
export interface VaultModuleOption {
  id: VaultPaneModuleId;
  module: VaultModule;
  label: string;
  // Shown under the label: the season of /vault's season modules.
  detail?: string;
}
export type VaultPane = "left" | "right";
export type DeckPaneView = "home" | "workspace";
export type DeckWorkspaceMode = "profile" | "season";
export type VaultFilterName = VaultCardFilterName;
export type VaultFilterFacet = Exclude<VaultFilterName, null>;
export type VaultDeckSize = 40 | 60 | 100;
// The table's sortable columns; each sorts by `${key}_asc` or `${key}_desc`.
export type VaultCardSortKey = "name" | "mana" | "rarity" | "set" | "released" | "quantity";
// The card search API's orders plus the ones only the browser-sorted Vault and Season Pool lists offer.
export type VaultCardOrder =
  | CardSearchOrder
  | "set_asc"
  | "set_desc"
  | "released_asc"
  | "released_desc"
  | "quantity_asc"
  | "quantity_desc";

export interface VaultCardSummary {
  cardId: string;
  collectorNumber: string;
  colors: string[];
  finishes: string[];
  imageUris: Record<string, unknown>;
  keywords: string[];
  layout: string | null;
  manaCost: string;
  manaValue: string;
  name: string;
  oracleText: string | null;
  power: string | null;
  rarity: string;
  setCode: string;
  // The set's Scryfall group, for the set filters (see VaultSetSearchItem).
  setGroupCode: string | null;
  setGroupName: string | null;
  // Scryfall's one-color set image, drawn before the set name when present.
  setIconSvgUri: string | null;
  setName: string;
  // The set's release date (YYYY-MM-DD), when known.
  setReleasedAt: string | null;
  toughness: string | null;
  typeLine: string;
}

export interface OwnedVaultCard extends VaultCardSummary {
  // The row's finish: one card per printing and finish in the Vault and the Season Pool (#334, #577).
  finish: CardFinish;
  // A Season Pool's included basic land copy: tagged Included and left out of pool counts (#333).
  isIncluded?: boolean;
  ownershipId: string;
  // The finishes a Vault card's printing comes in, for Change finish in its pop-up (#577).
  printingFinishes?: CardFinish[];
  // The Season Pool row this card shows, for Change finish in its pop-up (#334).
  poolEntry?: CardPoolEntry;
  personalQuantity: number;
  seasonFloorQuantity: number;
  seasonHolds: ProfileVaultSeasonHold[];
  quantity: number;
}

export interface DeckCard {
  card: VaultCardSummary;
  selectedCardId: string | null;
}

export interface DeckCardStack {
  card: VaultCardSummary;
  excessQuantity: number;
  hasCopyLimitWarning: boolean;
  hasOwnershipWarning: boolean;
  quantity: number;
  stackKey: string;
  uncoveredQuantity: number;
}

export interface VaultDeck {
  cards: DeckCard[];
  cardCount: number;
  // A Collection's sets and value (#283), from its loaded detail; null for a deck and until it loads.
  collection: ProfileDeckCollection | null;
  colorIdentity: string[];
  // The chosen cover while it shows; null while the default cover shows (#467).
  coverCardPrintingId: string | null;
  deckId: string;
  // Null for a Collection, which has no size.
  deckSize: number | null;
  // A Collection's cards are the saved Vault's cards from its sets; it holds none of its own.
  isCollection: boolean;
  isLoaded: boolean;
  keyCards: DeckCardSummary[];
  // Card counts by mana value 0 to 6, then 7+.
  manaCurve: number[];
  maxCopiesPerCard: number | null;
  name: string;
  ownerUserId: string | null;
  representativeCard: DeckCardSummary | null;
  savedCards: DeckCard[];
  // The server's version of savedCards, which a save sends back (#810); null until they load.
  version: string | null;
  // Season match stats; profile decks have none.
  stats: SeasonDeckStats | null;
  // The season deck's counted matches, from its detail; null until loaded and for profile decks.
  matches: SeasonDeckMatch[] | null;
  updatedAt: string;
}

export interface VaultSetSearchItem {
  code: string;
  // The set's top-level Scryfall parent, which the set filters group by; null until the card sync fills it.
  groupCode: string | null;
  groupName: string | null;
  id: string;
  name: string;
}

export type VaultSetFilterItem =
  // groupKey is the group's parent set code, unique where the groupName label may not be.
  | { groupKey: string; groupName: string; kind: "group"; sets: VaultSetSearchItem[] }
  | { kind: "set"; set: VaultSetSearchItem };

export type VaultCardFilters = VaultCardFilterSnapshot;

export interface VaultSearchResults {
  items: VaultCardSummary[];
  pagination: SearchPagination;
}

export interface VaultDeckBuilderPageProps {
  // The season decks the last Weekly Add save changed; they re-fetch with the pool on the next reload key.
  changedDeckIds?: readonly string[];
  // The season is archived, so its decks open and export but never change (#914). Null while no read has said: they
  // don't change then either. Left out, as on a profile workspace, its decks change.
  isSeasonArchived?: boolean | null;
  // The module a link asked for (?open=pool or ?open=decks); the workspace opens it in a pane.
  openModule?: VaultModule;
  // New on every navigation, even to the same address, so asking for the same module again reopens it.
  openRequestKey?: string;
  // Bumped by the season page after a Weekly Add save so a loaded Season Pool re-fetches in place.
  poolReloadKey?: number;
  seasonId?: string;
  // The season's set and additional sets, whose unowned printings the Season Pool can show and filter by.
  seasonSets?: VaultSetSearchItem[];
  // The season page's open Weekly Add has unsaved picks, so leaving warns (#361).
  weeklyAddIsDirty?: boolean;
  workspaceMode?: DeckWorkspaceMode;
}

export const VAULT_MANA_FILTERS = [
  { icon: "ms-w", symbol: "W" },
  { icon: "ms-u", symbol: "U" },
  { icon: "ms-b", symbol: "B" },
  { icon: "ms-r", symbol: "R" },
  { icon: "ms-g", symbol: "G" },
  { icon: "ms-c", symbol: "C" }
] as const;

export const VAULT_RARITY_OPTIONS = [
  { label: "Common", value: "common" },
  { label: "Uncommon", value: "uncommon" },
  { label: "Rare", value: "rare" },
  { label: "Mythic", value: "mythic" }
] as const;

export const VAULT_MANA_VALUE_OPTIONS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10+"] as const;
export const VAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, 200, 500] as const;
// Every card window opens in card-number order at VAULT_DEFAULT_PAGE_SIZE cards per page (#461, #282).
export const VAULT_DEFAULT_PAGE_SIZE = 100;
export const VAULT_DEFAULT_CARD_ORDER = "collector_number_asc" satisfies CardSearchOrder;
export const VAULT_DECK_SIZE_OPTIONS: VaultDeckSize[] = [40, 60, 100];
// Card Search sends its order to the API, and the deck pane offers the same list.
export const VAULT_CARD_ORDER_OPTIONS: { label: string; value: CardSearchOrder }[] = [
  { label: "Name A-Z", value: "name_asc" },
  { label: "Name Z-A", value: "name_desc" },
  { label: "Card # low", value: "collector_number_asc" },
  { label: "Card # high", value: "collector_number_desc" },
  { label: "Mana low", value: "mana_asc" },
  { label: "Mana high", value: "mana_desc" },
  { label: "Rarity low", value: "rarity_asc" },
  { label: "Rarity high", value: "rarity_desc" }
];
export const VAULT_OWNED_CARD_ORDER_OPTIONS: { label: string; value: VaultCardOrder }[] = [
  ...VAULT_CARD_ORDER_OPTIONS,
  { label: "Set A-Z", value: "set_asc" },
  { label: "Set Z-A", value: "set_desc" },
  { label: "Release oldest", value: "released_asc" },
  { label: "Release newest", value: "released_desc" },
  { label: "Owned fewest", value: "quantity_asc" },
  { label: "Owned most", value: "quantity_desc" }
];
export const VAULT_RARITY_ORDER = new Map([
  ["common", 1],
  ["uncommon", 2],
  ["rare", 3],
  ["mythic", 4]
]);
export const VAULT_FILTER_DROPDOWN_CLOSE_DELAY_MS = 120;
export const VAULT_SET_FILTER_PAGE_SIZE = 100;
export const PROFILE_WORKSPACE_MODULES: VaultModule[] = ["Search", "Vault", "Deck"];
export const SEASON_WORKSPACE_MODULES: VaultModule[] = ["Vault", "Deck"];
