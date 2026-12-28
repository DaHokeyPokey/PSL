import { useMemo, useState, type Dispatch, type SetStateAction } from "react";

import { VAULT_DEFAULT_CARD_ORDER, VAULT_DEFAULT_PAGE_SIZE, type VaultCardOrder } from "./vaultDeckBuilderTypes";

export type VaultCardFilterName = "set" | "mana" | "rarity" | "totalMana" | null;

export interface VaultCardFilterSnapshot {
  manaColors: string[];
  manaValues: string[];
  query: string;
  rarities: string[];
  setCodes: string[];
}

export interface VaultCardFilterState<TOrder extends string> {
  expandedSetGroups: string[];
  manaColors: string[];
  manaValues: string[];
  openFilter: VaultCardFilterName;
  order: TOrder;
  page: number;
  pageSize: number;
  query: string;
  rarities: string[];
  selectedSetCodes: string[];
  setExpandedSetGroups: Dispatch<SetStateAction<string[]>>;
  setManaColors: Dispatch<SetStateAction<string[]>>;
  setManaValues: Dispatch<SetStateAction<string[]>>;
  setOpenFilter: Dispatch<SetStateAction<VaultCardFilterName>>;
  setOrder: Dispatch<SetStateAction<TOrder>>;
  setPage: Dispatch<SetStateAction<number>>;
  setPageSize: Dispatch<SetStateAction<number>>;
  setQuery: Dispatch<SetStateAction<string>>;
  setRarities: Dispatch<SetStateAction<string[]>>;
  setSelectedSetCodes: Dispatch<SetStateAction<string[]>>;
  setSetFilterQuery: Dispatch<SetStateAction<string>>;
  setFilterQuery: string;
  snapshot: VaultCardFilterSnapshot;
  clearManaColors: () => void;
  clearManaValues: () => void;
  clearRarities: () => void;
  clearSetCodes: () => void;
  closeFilter: (filter: Exclude<VaultCardFilterName, null>) => void;
  filtersAreActive: (submittedFilters?: VaultCardFilterSnapshot | null) => boolean;
  resetFilters: () => void;
  toggleExpandedSetGroup: (groupKey: string) => void;
  toggleFilter: (filter: Exclude<VaultCardFilterName, null>) => void;
  toggleManaColor: (symbol: string) => void;
  toggleManaValue: (manaValue: string) => void;
  toggleRarity: (rarity: string) => void;
  toggleSetCode: (setCode: string) => void;
  toggleSetGroup: (sets: { code: string }[]) => void;
}

// Every card window starts at the same order and page size (#461), so none passes its own.
export function useVaultCardFilters<TOrder extends VaultCardOrder = VaultCardOrder>(): VaultCardFilterState<TOrder> {
  const [query, setQuery] = useState("");
  const [selectedSetCodes, setSelectedSetCodes] = useState<string[]>([]);
  const [manaColors, setManaColors] = useState<string[]>([]);
  const [rarities, setRarities] = useState<string[]>([]);
  const [manaValues, setManaValues] = useState<string[]>([]);
  const [openFilter, setOpenFilter] = useState<VaultCardFilterName>(null);
  const [expandedSetGroups, setExpandedSetGroups] = useState<string[]>([]);
  const [setFilterQuery, setSetFilterQuery] = useState("");
  const [pageSize, setPageSize] = useState<number>(VAULT_DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(1);
  // Card-number order is in every window's order list, the card search API's included.
  const [order, setOrder] = useState<TOrder>(VAULT_DEFAULT_CARD_ORDER as TOrder);
  // The same object until a filter changes, so a list filtered by it is worked out again only then (#551).
  const snapshot = useMemo(
    () => ({ manaColors, manaValues, query, rarities, setCodes: selectedSetCodes }),
    [manaColors, manaValues, query, rarities, selectedSetCodes]
  );

  return {
    expandedSetGroups,
    manaColors,
    manaValues,
    openFilter,
    order,
    page,
    pageSize,
    query,
    rarities,
    selectedSetCodes,
    setExpandedSetGroups,
    setManaColors,
    setManaValues,
    setOpenFilter,
    setOrder,
    setPage,
    setPageSize,
    setQuery,
    setRarities,
    setSelectedSetCodes,
    setSetFilterQuery,
    setFilterQuery,
    snapshot,
    clearManaColors: () => setManaColors([]),
    clearManaValues: () => setManaValues([]),
    clearRarities: () => setRarities([]),
    clearSetCodes: () => setSelectedSetCodes([]),
    closeFilter: (filter) => setOpenFilter((current) => (current === filter ? null : current)),
    filtersAreActive: (submittedFilters = null) =>
      query.trim().length > 0 ||
      selectedSetCodes.length > 0 ||
      manaColors.length > 0 ||
      rarities.length > 0 ||
      manaValues.length > 0 ||
      setFilterQuery.trim().length > 0 ||
      expandedSetGroups.length > 0 ||
      submittedFilters !== null,
    resetFilters: () => {
      setQuery("");
      setSelectedSetCodes([]);
      setManaColors([]);
      setRarities([]);
      setManaValues([]);
      setSetFilterQuery("");
      setExpandedSetGroups([]);
      setPage(1);
      setOpenFilter(null);
    },
    toggleExpandedSetGroup: (groupKey) =>
      setExpandedSetGroups((current) => toggleSelectedFilterValue(current, groupKey)),
    toggleFilter: (filter) => setOpenFilter((current) => (current === filter ? null : filter)),
    toggleManaColor: (symbol) => setManaColors((current) => toggleSelectedFilterValue(current, symbol)),
    toggleManaValue: (manaValue) => setManaValues((current) => toggleSelectedFilterValue(current, manaValue)),
    toggleRarity: (rarity) => setRarities((current) => toggleSelectedFilterValue(current, rarity)),
    toggleSetCode: (setCode) => setSelectedSetCodes((current) => toggleSelectedFilterValue(current, setCode)),
    toggleSetGroup: (sets) => {
      const setCodes = sets.map((set) => set.code);
      setSelectedSetCodes((current) => {
        const hasEverySet = setCodes.every((setCode) => current.includes(setCode));
        if (hasEverySet) {
          return current.filter((setCode) => !setCodes.includes(setCode));
        }

        return [...current, ...setCodes.filter((setCode) => !current.includes(setCode))];
      });
    }
  };
}

function toggleSelectedFilterValue(values: string[], value: string): string[] {
  return values.includes(value)
    ? values.filter((currentValue) => currentValue !== value)
    : [...values, value];
}
