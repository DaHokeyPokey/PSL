import { useState } from "react";

import {
  SetFilterGroup,
  SetFilterOption,
  VaultFilterDropdown,
  filterSetsForQuery,
  filterSummary,
  groupSetFilterItems
} from "./VaultCardPresentation";
import type { VaultSetSearchItem } from "./vaultDeckBuilderTypes";

export interface CollectionSetPickerProps {
  onChange: (setCodes: string[]) => void;
  selectedSetCodes: string[];
  setListError: string | null;
  sets: VaultSetSearchItem[];
}

// The sets a new Collection holds (#283), from the Vault Set filter's list and search: each set by its own
// code, and a group's box picks every set in it. Like that filter, the list opens from a dropdown (#604), so
// its length never pushes the dialog's buttons off-screen.
export function CollectionSetPicker({ onChange, selectedSetCodes, setListError, sets }: CollectionSetPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [expandedGroups, setExpandedGroups] = useState<string[]>([]);
  const items = groupSetFilterItems(filterSetsForQuery(sets, query));

  function toggle(setCodes: string[]) {
    const allPicked = setCodes.every((code) => selectedSetCodes.includes(code));
    onChange(
      allPicked
        ? selectedSetCodes.filter((code) => !setCodes.includes(code))
        : [...new Set([...selectedSetCodes, ...setCodes])]
    );
  }

  return (
    <fieldset aria-label="Collection sets" className="field">
      <VaultFilterDropdown
        isOpen={isOpen}
        label="Sets"
        onClose={() => setIsOpen(false)}
        onToggle={() => setIsOpen((open) => !open)}
        summary={filterSummary("None", selectedSetCodes.length)}
      >
        <div className="control psl-set-filter-search">
          <input
            aria-label="Search Collection sets"
            className="input"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search sets"
            type="search"
            value={query}
          />
        </div>
        <div className="psl-filter-option-list">
          {items.length > 0 ? (
            items.map((item) =>
              item.kind === "group" ? (
                <SetFilterGroup
                  expanded={expandedGroups.includes(item.groupKey)}
                  groupName={item.groupName}
                  key={item.groupKey}
                  onToggleExpanded={() =>
                    setExpandedGroups((groups) =>
                      groups.includes(item.groupKey)
                        ? groups.filter((group) => group !== item.groupKey)
                        : [...groups, item.groupKey]
                    )
                  }
                  onToggleGroup={() => toggle(item.sets.map((set) => set.code))}
                  onToggleSet={(setCode) => toggle([setCode])}
                  selectedSetCodes={selectedSetCodes}
                  sets={item.sets}
                />
              ) : (
                <SetFilterOption
                  key={item.set.id}
                  onToggle={() => toggle([item.set.code])}
                  selected={selectedSetCodes.includes(item.set.code)}
                  set={item.set}
                />
              )
            )
          ) : (
            <p className="psl-filter-empty">No sets match.</p>
          )}
        </div>
      </VaultFilterDropdown>
      <p className="help">{`${selectedSetCodes.length} set${selectedSetCodes.length === 1 ? "" : "s"} picked`}</p>
      {setListError ? <p className="help is-warning">{setListError}</p> : null}
    </fieldset>
  );
}
