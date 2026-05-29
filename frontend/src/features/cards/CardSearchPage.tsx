import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, RotateCcw, Search } from "lucide-react";
import {
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState
} from "react";

import { ApiClientError } from "../../api/client";
import {
  type CardSearchOrder,
  type CardSearchItem,
  type CardSearchResponse,
  type SetSearchItem,
  searchCards,
  searchSets
} from "../../api/cards";

const COLOR_FILTERS = [
  { label: "White", symbol: "W" },
  { label: "Blue", symbol: "U" },
  { label: "Black", symbol: "B" },
  { label: "Red", symbol: "R" },
  { label: "Green", symbol: "G" }
] as const;

const RARITY_OPTIONS = [
  { label: "Common", value: "common" },
  { label: "Uncommon", value: "uncommon" },
  { label: "Rare", value: "rare" },
  { label: "Mythic", value: "mythic" }
] as const;

const MANA_VALUE_OPTIONS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10+"] as const;
const CARD_PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const;
const CARD_ORDER_OPTIONS: { label: string; value: CardSearchOrder }[] = [
  { label: "Name ↑", value: "name_asc" },
  { label: "Name ↓", value: "name_desc" },
  { label: "Card # ↑", value: "collector_number_asc" },
  { label: "Card # ↓", value: "collector_number_desc" },
  { label: "Mana ↑", value: "mana_asc" },
  { label: "Mana ↓", value: "mana_desc" },
  { label: "Rarity ↑", value: "rarity_asc" },
  { label: "Rarity ↓", value: "rarity_desc" }
];
const FILTER_DROPDOWN_CLOSE_DELAY_MS = 120;
const PAGE_SCROLL_EDGE_OFFSET = 12;
const SCROLL_SHORTCUT_DEFAULT_BOTTOM = 16;
const SCROLL_SHORTCUT_SIZE = 44;
const SET_FILTER_PAGE_SIZE = 100;
const SET_GROUP_SUFFIXES = [" Commander", " Mystical Archive"] as const;

type FilterName = "set" | "rarity" | "color" | "mana" | null;
interface CardSearchCriteria {
  colors: string[];
  manaValues: string[];
  query: string;
  rarities: string[];
  setCodes: string[];
}
interface ScrollShortcutState {
  bottomOffset: number;
  canScrollDown: boolean;
  canScrollUp: boolean;
}
type SetFilterItem =
  | {
      kind: "group";
      groupName: string;
      sets: SetSearchItem[];
    }
  | {
      kind: "set";
      set: SetSearchItem;
    };

export function CardSearchPage() {
  const cardNameInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [selectedSetCodes, setSelectedSetCodes] = useState<string[]>([]);
  const [selectedColors, setSelectedColors] = useState<string[]>([]);
  const [selectedRarities, setSelectedRarities] = useState<string[]>([]);
  const [selectedManaValues, setSelectedManaValues] = useState<string[]>([]);
  const [availableSets, setAvailableSets] = useState<SetSearchItem[]>([]);
  const [cardResults, setCardResults] = useState<CardSearchResponse | null>(null);
  const [lastSearchCriteria, setLastSearchCriteria] = useState<CardSearchCriteria | null>(null);
  const [selectedCard, setSelectedCard] = useState<CardSearchItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [setListError, setSetListError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [isCardInputFocused, setIsCardInputFocused] = useState(false);
  const [openFilter, setOpenFilter] = useState<FilterName>(null);
  const [expandedSetGroups, setExpandedSetGroups] = useState<string[]>([]);
  const [setFilterQuery, setSetFilterQuery] = useState("");
  const [pageSize, setPageSize] = useState<number>(CARD_PAGE_SIZE_OPTIONS[0]);
  const [cardOrder, setCardOrder] = useState<CardSearchOrder>("name_asc");
  const [scrollShortcuts, setScrollShortcuts] = useState<ScrollShortcutState>({
    bottomOffset: SCROLL_SHORTCUT_DEFAULT_BOTTOM,
    canScrollDown: false,
    canScrollUp: false
  });
  const setFilterItems = groupSetFilterItems(filterSetsForQuery(availableSets, setFilterQuery));

  useEffect(() => {
    let isCurrent = true;

    async function loadSets() {
      try {
        const sets = await loadAllSets();
        if (isCurrent) {
          setAvailableSets(sets);
          setSetListError(null);
        }
      } catch {
        if (isCurrent) {
          setSetListError("Set list unavailable.");
        }
      }
    }

    void loadSets();
    return () => {
      isCurrent = false;
    };
  }, [cardResults, isSearching]);

  useEffect(() => {
    function handleOutsidePointerDown(event: PointerEvent) {
      const target = event.target;
      if (
        cardNameInputRef.current &&
        target instanceof Node &&
        !cardNameInputRef.current.contains(target)
      ) {
        setIsCardInputFocused(false);
      }
    }

    document.addEventListener("pointerdown", handleOutsidePointerDown);
    return () => {
      document.removeEventListener("pointerdown", handleOutsidePointerDown);
    };
  }, []);

  useEffect(() => {
    function updateScrollShortcuts() {
      setScrollShortcuts(currentScrollShortcutState());
    }

    updateScrollShortcuts();
    window.addEventListener("resize", updateScrollShortcuts);
    window.addEventListener("scroll", updateScrollShortcuts);
    return () => {
      window.removeEventListener("resize", updateScrollShortcuts);
      window.removeEventListener("scroll", updateScrollShortcuts);
    };
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const criteria = currentSearchCriteria();
    setLastSearchCriteria(criteria);
    await loadCardResults(criteria, pageSize, 0, cardOrder);
  }

  async function loadCardResults(
    criteria: CardSearchCriteria,
    limit: number,
    offset: number,
    order: CardSearchOrder
  ) {
    setError(null);
    setSelectedCard(null);
    setIsSearching(true);
    try {
      setCardResults(
        await searchCards({
          colors: criteria.colors,
          limit,
          manaValues: criteria.manaValues,
          offset,
          order: order === "name_asc" ? undefined : order,
          query: criteria.query,
          rarities: criteria.rarities,
          setCodes: criteria.setCodes
        })
      );
    } catch (caught) {
      setError(safeSearchError(caught));
    } finally {
      setIsSearching(false);
      window.requestAnimationFrame(() => {
        setScrollShortcuts(currentScrollShortcutState());
      });
    }
  }

  function currentSearchCriteria(): CardSearchCriteria {
    return {
      colors: selectedColors,
      manaValues: selectedManaValues,
      query: query.trim(),
      rarities: selectedRarities,
      setCodes: selectedSetCodes
    };
  }

  function handlePageSizeChange(nextPageSize: number) {
    setPageSize(nextPageSize);
    if (lastSearchCriteria) {
      void loadCardResults(lastSearchCriteria, nextPageSize, 0, cardOrder);
    }
  }

  function handlePageChange(nextPage: number) {
    if (!lastSearchCriteria) {
      return;
    }
    void loadCardResults(lastSearchCriteria, pageSize, (nextPage - 1) * pageSize, cardOrder).then(() => {
      scrollToPageTop();
    });
  }

  function handleOrderChange(nextOrder: CardSearchOrder) {
    setCardOrder(nextOrder);
    if (lastSearchCriteria) {
      void loadCardResults(lastSearchCriteria, pageSize, 0, nextOrder);
    }
  }

  function toggleColor(symbol: string) {
    setSelectedColors((current) => toggleSelected(current, symbol));
  }

  function toggleSetCode(setCode: string) {
    setSelectedSetCodes((current) => toggleSelected(current, setCode));
  }

  function toggleSetGroup(sets: SetSearchItem[]) {
    const setCodes = sets.map((set) => set.code);
    setSelectedSetCodes((current) => {
      const hasEverySet = setCodes.every((setCode) => current.includes(setCode));
      if (hasEverySet) {
        return current.filter((setCode) => !setCodes.includes(setCode));
      }

      return [...current, ...setCodes.filter((setCode) => !current.includes(setCode))];
    });
  }

  function toggleExpandedSetGroup(groupName: string) {
    setExpandedSetGroups((current) => toggleSelected(current, groupName));
  }

  function toggleRarity(rarity: string) {
    setSelectedRarities((current) => toggleSelected(current, rarity));
  }

  function toggleManaValue(manaValue: string) {
    setSelectedManaValues((current) => toggleSelected(current, manaValue));
  }

  function clearSetCodes() {
    setSelectedSetCodes([]);
  }

  function clearRarities() {
    setSelectedRarities([]);
  }

  function clearColors() {
    setSelectedColors([]);
  }

  function clearManaValues() {
    setSelectedManaValues([]);
  }

  function toggleFilter(filter: Exclude<FilterName, null>) {
    setOpenFilter((current) => (current === filter ? null : filter));
  }

  function closeFilter(filter: Exclude<FilterName, null>) {
    setOpenFilter((current) => (current === filter ? null : current));
  }

  return (
    <section className="section psl-page-section">
      <div className="psl-card-search-header">
        <h1>Find cards</h1>
        <p>Search the local card database.</p>
      </div>

      <form className="box psl-tool-panel psl-card-search-form" onSubmit={handleSubmit}>
        <div className="field psl-card-query-field">
          <label className="label" htmlFor="card-search-query">
            Card name
          </label>
          <div className="control has-icons-left">
            <input
              className="input"
              id="card-search-query"
              maxLength={120}
              onBlur={() => setIsCardInputFocused(false)}
              onChange={(event) => setQuery(event.target.value)}
              onFocus={() => setIsCardInputFocused(true)}
              placeholder={isCardInputFocused ? "" : "Enter card name here"}
              ref={cardNameInputRef}
              type="search"
              value={query}
            />
            <span className="icon is-left">
              <Search aria-hidden="true" size={18} />
            </span>
          </div>
        </div>

        <div className="field psl-card-search-actions">
          <button className="button is-primary psl-login-button" disabled={isSearching} type="submit">
            <Search aria-hidden="true" size={18} />
            <span>{isSearching ? "Searching" : "Search"}</span>
          </button>
        </div>

        <div className="psl-card-filter-row">
          <FilterDropdown
            isOpen={openFilter === "set"}
            label="Set"
            onClose={() => closeFilter("set")}
            onToggle={() => toggleFilter("set")}
            summary={filterSummary("All sets", selectedSetCodes.length)}
          >
            <ClearSelectedOption disabled={selectedSetCodes.length === 0} onClear={clearSetCodes} />
            <div className="control psl-set-filter-search">
              <input
                aria-label="Search sets"
                className="input"
                onChange={(event) => setSetFilterQuery(event.target.value)}
                placeholder="Search sets"
                type="search"
                value={setFilterQuery}
              />
            </div>
            <div className="psl-filter-option-list">
              {setFilterItems.length > 0 ? (
                setFilterItems.map((item) =>
                  item.kind === "group" ? (
                    <SetFilterGroup
                      expanded={expandedSetGroups.includes(item.groupName)}
                      groupName={item.groupName}
                      key={item.groupName}
                      onToggleExpanded={() => toggleExpandedSetGroup(item.groupName)}
                      onToggleGroup={() => toggleSetGroup(item.sets)}
                      onToggleSet={toggleSetCode}
                      selectedSetCodes={selectedSetCodes}
                      sets={item.sets}
                    />
                  ) : (
                    <SetFilterOption
                      key={item.set.id}
                      onToggle={() => toggleSetCode(item.set.code)}
                      selected={selectedSetCodes.includes(item.set.code)}
                      set={item.set}
                    />
                  )
                )
              ) : (
                <p className="psl-filter-empty">No sets match.</p>
              )}
            </div>
            {setListError ? <p className="help is-warning">{setListError}</p> : null}
          </FilterDropdown>

          <FilterDropdown
            isOpen={openFilter === "rarity"}
            label="Rarity"
            onClose={() => closeFilter("rarity")}
            onToggle={() => toggleFilter("rarity")}
            summary={filterSummary("Any rarity", selectedRarities.length)}
          >
            <ClearSelectedOption disabled={selectedRarities.length === 0} onClear={clearRarities} />
            <div className="psl-filter-option-list">
              {RARITY_OPTIONS.map((rarityOption) => (
                <label className="psl-filter-option" key={rarityOption.value}>
                  <input
                    checked={selectedRarities.includes(rarityOption.value)}
                    onChange={() => toggleRarity(rarityOption.value)}
                    type="checkbox"
                  />
                  <span
                    aria-hidden="true"
                    className={`psl-rarity-swatch psl-rarity-${rarityOption.value}`}
                  />
                  <span>{rarityOption.label}</span>
                </label>
              ))}
            </div>
          </FilterDropdown>

          <FilterDropdown
            isOpen={openFilter === "color"}
            label="Color"
            onClose={() => closeFilter("color")}
            onToggle={() => toggleFilter("color")}
            summary={filterSummary("Any color", selectedColors.length)}
          >
            <ClearSelectedOption disabled={selectedColors.length === 0} onClear={clearColors} />
            <div className="psl-filter-option-list">
              {COLOR_FILTERS.map((color) => (
                <label className="psl-filter-option" key={color.symbol}>
                  <input
                    checked={selectedColors.includes(color.symbol)}
                    onChange={() => toggleColor(color.symbol)}
                    type="checkbox"
                  />
                  <span className={`psl-color-swatch psl-color-${color.symbol}`} aria-hidden="true" />
                  <span>
                    {color.label} ({color.symbol})
                  </span>
                </label>
              ))}
            </div>
          </FilterDropdown>

          <FilterDropdown
            isOpen={openFilter === "mana"}
            label="Total mana"
            onClose={() => closeFilter("mana")}
            onToggle={() => toggleFilter("mana")}
            summary={filterSummary(
              "Any mana",
              selectedManaValues.length,
              MANA_VALUE_OPTIONS.length,
              "All mana"
            )}
          >
            <ClearSelectedOption disabled={selectedManaValues.length === 0} onClear={clearManaValues} />
            <div className="psl-filter-option-list psl-mana-filter-list">
              {MANA_VALUE_OPTIONS.map((manaValue) => (
                <label className="psl-filter-option" key={manaValue}>
                  <input
                    checked={selectedManaValues.includes(manaValue)}
                    onChange={() => toggleManaValue(manaValue)}
                    type="checkbox"
                  />
                  <span>{manaValue}</span>
                </label>
              ))}
            </div>
          </FilterDropdown>
        </div>
      </form>

      {error ? <div className="notification is-warning is-light">{error}</div> : null}
      <CardResults
        isSearching={isSearching}
        cardOrder={cardOrder}
        onGoToBottom={scrollToPageBottom}
        onGoToTop={scrollToPageTop}
        onOrderChange={handleOrderChange}
        onPageChange={handlePageChange}
        onPageSizeChange={handlePageSizeChange}
        onSelect={setSelectedCard}
        pageSize={pageSize}
        results={cardResults}
        scrollShortcuts={scrollShortcuts}
      />
      {selectedCard ? (
        <CardDetailModal card={selectedCard} onClose={() => setSelectedCard(null)} />
      ) : null}
    </section>
  );
}

function ClearSelectedOption({ disabled, onClear }: { disabled: boolean; onClear: () => void }) {
  return (
    <button
      className="button psl-filter-clear-option"
      disabled={disabled}
      onClick={onClear}
      type="button"
    >
      Clear selected
    </button>
  );
}

function FilterDropdown({
  children,
  isOpen,
  label,
  onClose,
  onToggle,
  summary
}: {
  children: ReactNode;
  isOpen: boolean;
  label: string;
  onClose: () => void;
  onToggle: () => void;
  summary: string;
}) {
  const closeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      clearCloseTimer();
    };
  }, []);

  function clearCloseTimer() {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }

  function scheduleClose() {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      onClose();
      closeTimerRef.current = null;
    }, FILTER_DROPDOWN_CLOSE_DELAY_MS);
  }

  return (
    <div
      className="field psl-filter-dropdown"
      onMouseEnter={clearCloseTimer}
      onMouseLeave={scheduleClose}
      onPointerEnter={clearCloseTimer}
      onPointerLeave={scheduleClose}
    >
      <span className="label">{label}</span>
      <button
        aria-expanded={isOpen}
        aria-label={label}
        className="button psl-filter-dropdown-trigger"
        onClick={() => {
          clearCloseTimer();
          onToggle();
        }}
        type="button"
      >
        <span>{summary}</span>
        <ChevronDown aria-hidden="true" size={16} />
      </button>
      {isOpen ? <div className="psl-filter-dropdown-menu">{children}</div> : null}
    </div>
  );
}

function SetFilterGroup({
  expanded,
  groupName,
  onToggleExpanded,
  onToggleGroup,
  onToggleSet,
  selectedSetCodes,
  sets
}: {
  expanded: boolean;
  groupName: string;
  onToggleExpanded: () => void;
  onToggleGroup: () => void;
  onToggleSet: (setCode: string) => void;
  selectedSetCodes: string[];
  sets: SetSearchItem[];
}) {
  const groupIsSelected = sets.every((set) => selectedSetCodes.includes(set.code));
  const ExpandIcon = expanded ? ChevronDown : ChevronRight;

  return (
    <div className="psl-set-filter-group">
      <div className="psl-set-filter-group-header">
        <label className="psl-filter-option psl-set-filter-group-option">
          <input checked={groupIsSelected} onChange={onToggleGroup} type="checkbox" />
          <span>{groupName}</span>
        </label>
        <button
          aria-expanded={expanded}
          aria-label={`${expanded ? "Collapse" : "Expand"} ${groupName} sets`}
          className="button psl-set-filter-expand"
          onClick={onToggleExpanded}
          type="button"
        >
          <ExpandIcon aria-hidden="true" size={15} />
        </button>
      </div>
      {expanded ? (
        <div className="psl-set-filter-children">
          {sets.map((set) => (
            <SetFilterOption
              key={set.id}
              onToggle={() => onToggleSet(set.code)}
              selected={selectedSetCodes.includes(set.code)}
              set={set}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SetFilterOption({
  onToggle,
  selected,
  set
}: {
  onToggle: () => void;
  selected: boolean;
  set: SetSearchItem;
}) {
  return (
    <label className="psl-filter-option">
      <input checked={selected} onChange={onToggle} type="checkbox" />
      <span>
        {set.name} ({set.code.toUpperCase()})
      </span>
    </label>
  );
}

function CardResults({
  cardOrder,
  isSearching,
  onGoToBottom,
  onGoToTop,
  onOrderChange,
  onPageChange,
  onPageSizeChange,
  onSelect,
  pageSize,
  results,
  scrollShortcuts
}: {
  cardOrder: CardSearchOrder;
  isSearching: boolean;
  onGoToBottom: () => void;
  onGoToTop: () => void;
  onOrderChange: (order: CardSearchOrder) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onSelect: (card: CardSearchItem) => void;
  pageSize: number;
  results: CardSearchResponse | null;
  scrollShortcuts: ScrollShortcutState;
}) {
  if (results === null) {
    return null;
  }

  if (results.items.length === 0) {
    return <div className="notification is-light">No cards found.</div>;
  }

  return (
    <>
      <CardResultTopControls
        cardOrder={cardOrder}
        disabled={isSearching}
        onOrderChange={onOrderChange}
        onPageSizeChange={onPageSizeChange}
        pageSize={pageSize}
        results={results}
      />
      <div className="psl-card-image-grid">
        {results.items.map((card) => (
          <CardResultTile card={card} key={card.id} onSelect={onSelect} />
        ))}
      </div>
      <CardResultControls
        disabled={isSearching}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        pageSize={pageSize}
        results={results}
      />
      <CardResultScrollShortcuts
        disabled={isSearching}
        onGoToBottom={onGoToBottom}
        onGoToTop={onGoToTop}
        scrollShortcuts={scrollShortcuts}
      />
    </>
  );
}

function CardResultTile({
  card,
  onSelect
}: {
  card: CardSearchItem;
  onSelect: (card: CardSearchItem) => void;
}) {
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const backFaceImage = cardFaceImageUri(card, 1);
  const canFlip = backFaceImage !== null;
  const isShowingBackFace = shownFaceIndex > 0;

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  return (
    <article
      className={`psl-card-image-result${canFlip ? " psl-card-image-result-flippable" : ""}`}
    >
      <div className="psl-card-tile-frame">
        <button
          aria-label={`View details for ${card.name}`}
          className="psl-card-tile"
          onClick={() => onSelect(card)}
          type="button"
        >
          <CardImage card={card} className="psl-card-tile-image" faceIndex={shownFaceIndex} />
        </button>
        {canFlip ? (
          <button
            aria-label={`${isShowingBackFace ? "Show front" : "Show back"} of ${card.name}`}
            aria-pressed={isShowingBackFace}
            className="button psl-card-flip-button"
            onClick={toggleFace}
            type="button"
          >
            <RotateCcw aria-hidden="true" size={19} strokeWidth={2.5} />
          </button>
        ) : null}
      </div>
    </article>
  );
}

function CardResultTopControls({
  cardOrder,
  disabled,
  onOrderChange,
  onPageSizeChange,
  pageSize,
  results
}: {
  cardOrder: CardSearchOrder;
  disabled: boolean;
  onOrderChange: (order: CardSearchOrder) => void;
  onPageSizeChange: (pageSize: number) => void;
  pageSize: number;
  results: CardSearchResponse;
}) {
  const pagination = cardPagination(results);

  function handlePageSizeSelect(event: ChangeEvent<HTMLSelectElement>) {
    onPageSizeChange(Number(event.target.value));
  }

  function handleOrderSelect(event: ChangeEvent<HTMLSelectElement>) {
    onOrderChange(event.target.value as CardSearchOrder);
  }

  return (
    <div className="psl-card-result-toolbar">
      <CardResultCount
        disabled={disabled}
        onPageSizeChange={handlePageSizeSelect}
        pageSize={pageSize}
        rangeText={pagination.rangeText}
      />
      <label className="psl-inline-select-label psl-card-order-control">
        <span>Order</span>
        <select
          aria-label="Order cards"
          className="select psl-inline-select psl-order-select"
          disabled={disabled}
          onChange={handleOrderSelect}
          value={cardOrder}
        >
          {CARD_ORDER_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function CardResultControls({
  disabled,
  onPageChange,
  onPageSizeChange,
  pageSize,
  results
}: {
  disabled: boolean;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  pageSize: number;
  results: CardSearchResponse;
}) {
  const pagination = cardPagination(results);

  function handlePageSizeSelect(event: ChangeEvent<HTMLSelectElement>) {
    onPageSizeChange(Number(event.target.value));
  }

  return (
    <div className="psl-card-result-toolbar psl-card-result-toolbar-bottom">
      <CardResultCount
        disabled={disabled}
        onPageSizeChange={handlePageSizeSelect}
        pageSize={pageSize}
        rangeText={pagination.rangeText}
      />
      <div className="psl-card-pagination-cluster">
        <nav aria-label="Card result pages" className="psl-card-pagination">
          <button
            aria-label="First page"
            className="psl-pagination-button"
            disabled={disabled || pagination.currentPage <= 1}
            onClick={() => onPageChange(1)}
            type="button"
          >
            &lt;&lt;
          </button>
          <button
            aria-label="Previous page"
            className="psl-pagination-button"
            disabled={disabled || pagination.currentPage <= 1}
            onClick={() => onPageChange(pagination.currentPage - 1)}
            type="button"
          >
            &lt;
          </button>
          <div className="psl-inline-select-label">
            <PageSelectDropdown
              currentPage={pagination.currentPage}
              disabled={disabled}
              onPageChange={onPageChange}
              totalPages={pagination.totalPages}
            />
            <span>out of {pagination.totalPages}</span>
          </div>
          <button
            aria-label="Next page"
            className="psl-pagination-button"
            disabled={disabled || pagination.currentPage >= pagination.totalPages}
            onClick={() => onPageChange(pagination.currentPage + 1)}
            type="button"
          >
            &gt;
          </button>
          <button
            aria-label="Last page"
            className="psl-pagination-button"
            disabled={disabled || pagination.currentPage >= pagination.totalPages}
            onClick={() => onPageChange(pagination.totalPages)}
            type="button"
          >
            &gt;&gt;
          </button>
        </nav>
      </div>
    </div>
  );
}

function PageSelectDropdown({
  currentPage,
  disabled,
  onPageChange,
  totalPages
}: {
  currentPage: number;
  disabled: boolean;
  onPageChange: (page: number) => void;
  totalPages: number;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    function closeOnOutsideClick(event: MouseEvent) {
      if (wrapperRef.current?.contains(event.target as Node)) {
        return;
      }
      setIsOpen(false);
    }

    function closeOnEscape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    }

    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);

    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [isOpen]);

  useEffect(() => {
    if (disabled) {
      setIsOpen(false);
    }
  }, [disabled]);

  function selectPage(page: number) {
    setIsOpen(false);
    if (page !== currentPage) {
      onPageChange(page);
    }
  }

  const selectWidth = numericSelectWidth(totalPages);

  return (
    <div className="psl-page-select-wrapper" ref={wrapperRef}>
      <button
        aria-controls={isOpen ? "card-page-select-list" : undefined}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
        aria-label="Page"
        className="psl-inline-select psl-page-select psl-page-select-trigger"
        disabled={disabled}
        onClick={() => setIsOpen((open) => !open)}
        role="combobox"
        style={{ width: selectWidth }}
        type="button"
      >
        <span>{currentPage}</span>
        <ChevronDown aria-hidden="true" size={14} />
      </button>
      {isOpen ? (
        <div
          aria-label="Page"
          className="psl-page-option-list"
          id="card-page-select-list"
          role="listbox"
        >
          {Array.from({ length: totalPages }, (_, index) => index + 1).map((page) => (
            <button
              aria-selected={page === currentPage}
              className="psl-page-option"
              key={page}
              onClick={() => selectPage(page)}
              role="option"
              type="button"
            >
              {page}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CardResultScrollShortcuts({
  disabled,
  onGoToBottom,
  onGoToTop,
  scrollShortcuts
}: {
  disabled: boolean;
  onGoToBottom: () => void;
  onGoToTop: () => void;
  scrollShortcuts: ScrollShortcutState;
}) {
  const showScrollLane = scrollShortcuts.canScrollUp || scrollShortcuts.canScrollDown;

  if (!showScrollLane) {
    return null;
  }

  return (
    <div
      className="psl-card-result-scroll-lane"
      style={{ "--psl-card-scroll-bottom": `${scrollShortcuts.bottomOffset}px` } as CSSProperties}
    >
      {scrollShortcuts.canScrollUp ? (
        <button
          aria-label="Back to top"
          className="button is-light psl-scroll-shortcut psl-card-result-scroll-button"
          disabled={disabled}
          onClick={onGoToTop}
          title="Back to top"
          type="button"
        >
          <ArrowUp aria-hidden="true" size={18} />
        </button>
      ) : null}
      {scrollShortcuts.canScrollDown ? (
        <button
          aria-label="To bottom"
          className="button is-light psl-scroll-shortcut psl-card-result-scroll-button"
          disabled={disabled}
          onClick={onGoToBottom}
          title="To bottom"
          type="button"
        >
          <ArrowDown aria-hidden="true" size={18} />
        </button>
      ) : null}
    </div>
  );
}

function CardResultCount({
  disabled,
  onPageSizeChange,
  pageSize,
  rangeText
}: {
  disabled: boolean;
  onPageSizeChange: (event: ChangeEvent<HTMLSelectElement>) => void;
  pageSize: number;
  rangeText: string;
}) {
  return (
    <div className="psl-card-result-count">
      <label className="psl-inline-select-label">
        <span>Showing</span>
        <select
          aria-label="Cards per page"
          className="select psl-inline-select psl-page-size-select"
          disabled={disabled}
          onChange={onPageSizeChange}
          style={{ width: numericSelectWidth(CARD_PAGE_SIZE_OPTIONS[CARD_PAGE_SIZE_OPTIONS.length - 1]) }}
          value={pageSize}
        >
          {CARD_PAGE_SIZE_OPTIONS.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
        <span>cards</span>
        <span>{rangeText}</span>
      </label>
    </div>
  );
}

function CardDetailModal({
  card,
  onClose
}: {
  card: CardSearchItem;
  onClose: () => void;
}) {
  const displayName = cardDisplayName(card.name);
  const [shownFaceIndex, setShownFaceIndex] = useState(0);
  const faceDetails = cardFaceDetails(card, shownFaceIndex);
  const backFaceImage = cardFaceImageUri(card, 1);
  const canFlip = backFaceImage !== null;
  const isShowingBackFace = shownFaceIndex > 0;
  const typeTags = cardTypeTags(faceDetails.typeLine);
  const keywordTags = faceDetails.keywords;

  function toggleFace() {
    setShownFaceIndex((current) => (current > 0 ? 0 : 1));
  }

  return (
    <div className="modal is-active">
      <button
        aria-label="Close card details"
        className="modal-background psl-modal-background-button"
        onClick={onClose}
        type="button"
      />
      <section
        aria-label={`${displayName} details`}
        aria-modal="true"
        className="modal-card psl-card-modal"
        role="dialog"
      >
        <button
          aria-label="Close card details"
          className="delete psl-card-modal-close"
          onClick={onClose}
          type="button"
        />
        <header className="modal-card-head psl-card-modal-head">
          <div className="psl-card-modal-title-row">
            <h2 className="modal-card-title">{displayName}</h2>
            <p className="subtitle is-6 psl-card-modal-set-line">
              {card.set.name} ({card.set.code.toUpperCase()}) #{card.collectorNumber}
            </p>
          </div>
        </header>
        <div className="modal-card-body psl-card-modal-body">
          <div
            className={`psl-card-modal-image-frame${canFlip ? " psl-card-modal-image-frame-flippable" : ""}`}
          >
            <CardImage card={card} className="psl-card-modal-image" faceIndex={shownFaceIndex} />
            {canFlip ? (
              <button
                aria-label={`${isShowingBackFace ? "Show front" : "Show back"} of ${card.name}`}
                aria-pressed={isShowingBackFace}
                className="button psl-card-flip-button psl-card-modal-flip-button"
                onClick={toggleFace}
                type="button"
              >
                <RotateCcw aria-hidden="true" size={19} strokeWidth={2.5} />
              </button>
            ) : null}
          </div>
          <div className="content psl-card-modal-details">
            {faceDetails.oracleText ? (
              <div className="psl-card-modal-oracle">
                {oracleParagraphs(faceDetails.oracleText).map((paragraph, index) => (
                  <p className="psl-card-modal-oracle-paragraph" key={`${index}-${paragraph}`}>
                    {formatOracleParagraph(paragraph)}
                  </p>
                ))}
              </div>
            ) : null}
            {faceDetails.power || faceDetails.toughness ? (
              <p className="psl-card-modal-power">
                {faceDetails.power ?? "-"} / {faceDetails.toughness ?? "-"}
              </p>
            ) : null}
            <div className="psl-card-modal-tag-stack">
              <div className="tags psl-card-modal-metadata">
                {faceDetails.manaCost ? <ManaCost manaCost={faceDetails.manaCost} /> : null}
                {card.rarity ? <RarityTag rarity={card.rarity} /> : null}
                {card.finishes.map((finish) => (
                  <span className="tag is-success is-light" key={finish}>
                    {finish}
                  </span>
                ))}
              </div>
              {typeTags.length > 0 ? (
                <div className="tags psl-card-modal-type-tags">
                  {typeTags.map((typeTag) => (
                    <span className="tag psl-card-type-tag" key={typeTag}>
                      {typeTag}
                    </span>
                  ))}
                </div>
              ) : null}
              {keywordTags.length > 0 ? (
                <div className="tags psl-card-modal-keyword-tags">
                  {keywordTags.map((keywordTag) => (
                    <span className="tag psl-card-keyword-tag" key={keywordTag}>
                      {keywordTag}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

function ManaCost({ manaCost }: { manaCost: string }) {
  const symbols = manaSymbols(manaCost);

  if (symbols.length === 0) {
    return null;
  }

  return (
    <span aria-label={`Mana cost ${symbols.join(" ")}`} className="psl-card-modal-mana-cost">
      {symbols.map((symbol, index) => (
        <ManaSymbol key={`${symbol}-${index}`} symbol={symbol} />
      ))}
    </span>
  );
}

function ManaSymbol({ symbol }: { symbol: string }) {
  return (
    <span
      aria-label={manaSymbolLabel(symbol)}
      className={`psl-mana-symbol psl-mana-symbol-${manaSymbolClassName(symbol)}`}
      title={manaSymbolLabel(symbol)}
    >
      {symbol}
    </span>
  );
}

function RarityTag({ rarity }: { rarity: string }) {
  return <span className={`tag psl-rarity-tag psl-rarity-tag-${rarity}`}>{formatRarity(rarity)}</span>;
}

interface CardFaceDetails {
  colors: string[];
  keywords: string[];
  manaCost: string | null;
  oracleText: string | null;
  power: string | null;
  toughness: string | null;
  typeLine: string | null;
}

interface OracleTextSegment {
  italic: boolean;
  text: string;
}

const ORACLE_ABILITY_WORD_DELIMITER = " — ";

function cardDisplayName(name: string): string {
  return name.replace(/\s+\/\/\s+/g, "/");
}

function CardImage({
  card,
  className,
  faceIndex = 0
}: {
  card: CardSearchItem;
  className: string;
  faceIndex?: number;
}) {
  const imageUrl = cardFaceImageUri(card, faceIndex);
  if (!imageUrl) {
    return (
      <span className={`${className} psl-card-image-empty`} role="img" aria-label={card.name}>
        No image
      </span>
    );
  }

  return <img alt={card.name} className={className} loading="lazy" src={imageUrl} />;
}

function cardFaceImageUri(card: CardSearchItem, faceIndex: number): string | null {
  const faceImages = cardFaceImageUris(card);
  const imageUris = faceImages[faceIndex] ?? (faceIndex === 0 ? card.imageUris : null);
  if (!imageUris) {
    return null;
  }
  return (
    imageUri(imageUris, "normal") ??
    imageUri(imageUris, "large") ??
    imageUri(imageUris, "small") ??
    imageUri(imageUris, "png")
  );
}

function cardFaceImageUris(card: CardSearchItem): Record<string, unknown>[] {
  const faces = card.imageUris.faces;
  if (!Array.isArray(faces)) {
    return [];
  }
  return faces.filter(isRecord);
}

function cardFaceDetails(card: CardSearchItem, faceIndex: number): CardFaceDetails {
  const face = cardFaceImageUris(card)[faceIndex];
  const fallbackToCard = faceIndex === 0;

  return {
    colors: faceStringArray(face, "colors") ?? (fallbackToCard ? card.colors : []),
    keywords: faceStringArray(face, "keywords") ?? (fallbackToCard ? card.keywords : []),
    manaCost: faceString(face, "mana_cost") ?? (fallbackToCard ? card.manaCost : null),
    oracleText: faceString(face, "oracle_text") ?? (fallbackToCard ? card.oracleText : null),
    power: faceString(face, "power") ?? (fallbackToCard ? card.power : null),
    toughness: faceString(face, "toughness") ?? (fallbackToCard ? card.toughness : null),
    typeLine: faceString(face, "type_line") ?? (fallbackToCard ? card.typeLine : null)
  };
}

function oracleParagraphs(text: string): string[] {
  return text
    .split(/\n+/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
}

function cardTypeTags(typeLine: string | null): string[] {
  if (!typeLine) {
    return [];
  }

  return typeLine
    .replace(/\s+[-\u2013\u2014]\s+/g, " ")
    .split(/\s+/)
    .map((typeTag) => typeTag.trim())
    .filter(Boolean);
}

function manaSymbols(manaCost: string): string[] {
  const matches = [...manaCost.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]?.trim()).filter(Boolean);

  if (matches.length > 0) {
    return matches;
  }

  return manaCost.trim() ? [manaCost.trim()] : [];
}

function manaSymbolClassName(symbol: string): string {
  return symbol.replace(/[^a-zA-Z0-9]/g, "-").toUpperCase();
}

function manaSymbolLabel(symbol: string): string {
  const symbolLabels: Record<string, string> = {
    B: "black mana",
    C: "colorless mana",
    G: "green mana",
    R: "red mana",
    U: "blue mana",
    W: "white mana",
    X: "X mana"
  };

  return symbolLabels[symbol.toUpperCase()] ?? `${symbol} mana`;
}

function formatOracleParagraph(paragraph: string): ReactNode[] {
  return oracleTextSegments(paragraph).map((segment, index) => {
    const content = formatTextWithManaSymbols(segment.text, index);

    if (!segment.italic) {
      return content;
    }

    return (
      <em className="psl-card-modal-oracle-emphasis" key={`${index}-${segment.text}`}>
        {content}
      </em>
    );
  });
}

function formatTextWithManaSymbols(text: string, segmentIndex: number): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;

  for (const match of text.matchAll(/\{([^}]+)\}/g)) {
    const matchStart = match.index ?? 0;
    const symbol = match[1]?.trim();

    if (matchStart > cursor) {
      nodes.push(text.slice(cursor, matchStart));
    }

    if (symbol) {
      nodes.push(<ManaSymbol key={`${segmentIndex}-${matchStart}-${symbol}`} symbol={symbol} />);
    }

    cursor = matchStart + match[0].length;
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }

  return nodes.length > 0 ? nodes : [text];
}

function oracleTextSegments(paragraph: string): OracleTextSegment[] {
  const segments: OracleTextSegment[] = [];
  const abilityWordEnd = paragraph.indexOf(ORACLE_ABILITY_WORD_DELIMITER);
  let remainingText = paragraph;

  if (abilityWordEnd > 0) {
    const abilityWord = paragraph.slice(0, abilityWordEnd);
    if (isLikelyAbilityWord(abilityWord)) {
      segments.push({ italic: true, text: abilityWord });
      segments.push({ italic: false, text: ORACLE_ABILITY_WORD_DELIMITER });
      remainingText = paragraph.slice(abilityWordEnd + ORACLE_ABILITY_WORD_DELIMITER.length);
    }
  }

  appendReminderTextSegments(segments, remainingText);
  return segments.filter((segment) => segment.text.length > 0);
}

function appendReminderTextSegments(segments: OracleTextSegment[], text: string) {
  const reminderTextPattern = /\([^()]+\)/g;
  let cursor = 0;

  for (const match of text.matchAll(reminderTextPattern)) {
    const matchStart = match.index ?? 0;
    if (matchStart > cursor) {
      segments.push({ italic: false, text: text.slice(cursor, matchStart) });
    }
    segments.push({ italic: true, text: match[0] });
    cursor = matchStart + match[0].length;
  }

  if (cursor < text.length) {
    segments.push({ italic: false, text: text.slice(cursor) });
  }
}

function isLikelyAbilityWord(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length > 0 && trimmed.length <= 40 && !/^choose\b/i.test(trimmed) && !/[.:;!?()[\]{}]/.test(trimmed);
}

function imageUri(imageUris: Record<string, unknown>, key: string): string | null {
  const value = imageUris[key];
  return typeof value === "string" ? value : null;
}

function faceString(face: Record<string, unknown> | undefined, key: string): string | null {
  const value = face?.[key];
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function faceStringArray(face: Record<string, unknown> | undefined, key: string): string[] | null {
  const value = face?.[key];
  if (!Array.isArray(value)) {
    return null;
  }
  return value.filter((item): item is string => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toggleSelected(values: string[], value: string): string[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

async function loadAllSets(): Promise<SetSearchItem[]> {
  const allSets: SetSearchItem[] = [];
  let offset = 0;
  let hasMore = true;

  while (hasMore) {
    const page = await searchSets({ limit: SET_FILTER_PAGE_SIZE, offset });
    allSets.push(...page.items);
    hasMore = page.pagination.hasMore;
    offset += page.pagination.limit;
  }

  return allSets;
}

function filterSetsForQuery(sets: SetSearchItem[], query: string): SetSearchItem[] {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return sets;
  }

  const setNames = new Set(sets.map((set) => set.name));
  return sets.filter((set) =>
    [set.name, set.code, setGroupName(set.name, setNames)].some((value) =>
      value.toLowerCase().includes(normalizedQuery)
    )
  );
}

function groupSetFilterItems(sets: SetSearchItem[]): SetFilterItem[] {
  const setNames = new Set(sets.map((set) => set.name));
  const setsByGroup = new Map<string, SetSearchItem[]>();
  for (const set of sets) {
    const groupName = setGroupName(set.name, setNames);
    setsByGroup.set(groupName, [...(setsByGroup.get(groupName) ?? []), set]);
  }

  const emittedGroups = new Set<string>();
  const items: SetFilterItem[] = [];
  for (const set of sets) {
    const groupName = setGroupName(set.name, setNames);
    const groupedSets = setsByGroup.get(groupName) ?? [set];
    if (groupedSets.length > 1) {
      if (!emittedGroups.has(groupName)) {
        items.push({ kind: "group", groupName, sets: groupedSets });
        emittedGroups.add(groupName);
      }
      continue;
    }

    items.push({ kind: "set", set });
  }

  return items;
}

function setGroupName(name: string, setNames: Set<string>): string {
  const separatorIndex = name.indexOf(":");
  if (separatorIndex <= 0) {
    for (const suffix of SET_GROUP_SUFFIXES) {
      if (name.endsWith(suffix)) {
        const baseName = name.slice(0, -suffix.length).trim();
        if (setNames.has(baseName)) {
          return baseName;
        }
      }
    }

    return name;
  }

  return name.slice(0, separatorIndex).trim();
}

function filterSummary(
  emptyLabel: string,
  count: number,
  total?: number,
  allLabel = "All selected"
): string {
  if (count === 0) {
    return emptyLabel;
  }
  if (total !== undefined && count === total) {
    return allLabel;
  }
  return `${count} selected`;
}

function cardPagination(results: CardSearchResponse): {
  currentPage: number;
  rangeText: string;
  totalPages: number;
} {
  const totalCount = results.pagination.totalCount ?? results.pagination.offset + results.items.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / results.pagination.limit));
  const currentPage = Math.min(
    totalPages,
    Math.max(1, Math.floor(results.pagination.offset / results.pagination.limit) + 1)
  );
  const start = results.pagination.offset + 1;
  const end = results.pagination.offset + results.items.length;
  const range = start === end ? String(start) : `${start}-${end}`;
  return {
    currentPage,
    rangeText: `${range} out of ${totalCount} card${totalCount === 1 ? "" : "s"}`,
    totalPages
  };
}

function numericSelectWidth(maxValue: number) {
  const digitCount = String(maxValue).length;
  return `${Math.max(4.2, digitCount * 0.65 + 2.25).toFixed(2)}rem`;
}

function currentScrollShortcutState(): ScrollShortcutState {
  const scrollTop = window.scrollY || document.documentElement.scrollTop;
  const scrollHeight = document.documentElement.scrollHeight;
  const viewportHeight = window.innerHeight;
  const canScroll = scrollHeight > viewportHeight + PAGE_SCROLL_EDGE_OFFSET;
  return {
    bottomOffset: currentScrollShortcutBottomOffset(viewportHeight),
    canScrollDown: canScroll && scrollTop + viewportHeight < scrollHeight - PAGE_SCROLL_EDGE_OFFSET,
    canScrollUp: canScroll && scrollTop > PAGE_SCROLL_EDGE_OFFSET
  };
}

function currentScrollShortcutBottomOffset(viewportHeight: number): number {
  const bottomToolbar = document.querySelector<HTMLElement>(".psl-card-result-toolbar-bottom");
  if (!bottomToolbar) {
    return SCROLL_SHORTCUT_DEFAULT_BOTTOM;
  }

  const toolbarRect = bottomToolbar.getBoundingClientRect();
  if (toolbarRect.top >= viewportHeight || toolbarRect.bottom <= 0) {
    return SCROLL_SHORTCUT_DEFAULT_BOTTOM;
  }

  const toolbarCenter = toolbarRect.top + toolbarRect.height / 2;
  const alignedOffset = viewportHeight - toolbarCenter - SCROLL_SHORTCUT_SIZE / 2;
  return Math.max(SCROLL_SHORTCUT_DEFAULT_BOTTOM, Math.ceil(alignedOffset));
}

function formatRarity(rarity: string): string {
  return rarity.charAt(0).toUpperCase() + rarity.slice(1);
}

function safeSearchError(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return "We could not search cards right now.";
}

function scrollToPageBottom() {
  window.scrollTo({ top: document.documentElement.scrollHeight });
}

function scrollToPageTop() {
  window.scrollTo({ top: 0 });
}
