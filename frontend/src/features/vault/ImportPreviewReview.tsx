import { useRef, useState, type ChangeEvent, type Ref } from "react";
import { flushSync } from "react-dom";

import type { ImportPreview } from "../../api/imports";
import { countLabel, formatCount } from "../../app/formatCount";
import {
  importReadiness,
  rowBlocksImport,
  rowCandidates,
  sectionExclusionReason,
  type ImportRowState
} from "./importReconciliation";
import { vaultRangeOfTotal } from "./VaultCardPresentation";

type PreviewRow = ImportPreview["rows"][number];
type RowStatus = PreviewRow["status"];
type Printing = NonNullable<PreviewRow["printing"]>;

const PAGE_SIZE = 100;

// Summary and filter order. The symbol is decoration; the label always carries the meaning.
const STATUSES: Record<RowStatus, { count: keyof ImportPreview["counts"]; symbol: string; label: string; filter: string }> = {
  exact: { count: "exact", symbol: "✓", label: "Exact", filter: "Exact" },
  inferred: { count: "inferred", symbol: "~", label: "Inferred", filter: "Inferred" },
  ambiguous: { count: "ambiguous", symbol: "⚠", label: "Needs review", filter: "Needs review" },
  unresolved: { count: "unresolved", symbol: "✕", label: "Not found", filter: "Unresolved" },
  // This filter also lists every row the user excluded.
  unsupported: { count: "unsupported", symbol: "⊘", label: "Unsupported section", filter: "Excluded/Unsupported" },
  parse_error: { count: "parseError", symbol: "✕", label: "Unreadable", filter: "Errors" }
};
const STATUS_ORDER = Object.keys(STATUSES) as RowStatus[];

function StatusLabel({ status }: { status: RowStatus }) {
  return (
    <span className={`psl-import-status psl-import-status-${status}`}>
      <span aria-hidden="true">{STATUSES[status].symbol}</span> {STATUSES[status].label}
    </span>
  );
}

function printingName({ collectorNumber, set }: Printing): string {
  return `${set.name} (${set.code.toUpperCase()}) #${collectorNumber}`;
}

function printingOption(printing: Printing): string {
  return [printingName(printing), printing.rarity, printing.finishes.join(", ")].filter(Boolean).join(" · ");
}

function rowDetails(row: PreviewRow): string {
  if (row.printing) {
    return printingName(row.printing);
  }
  return row.status === "ambiguous" ? `${row.candidateCount} printings match` : (row.issue?.message ?? "");
}

// Names a row's controls, such as "Forest, line 3"; a parse error may have only its line.
function rowLabel(row: PreviewRow): string {
  const name = row.cardName ?? row.sourceText;
  return name ? `${name}, line ${row.lineNumber}` : `line ${row.lineNumber}`;
}

// Says who picked the printing, so a choice never passes for one the source supplied.
function choiceNote(row: PreviewRow, state: ImportRowState): string | null {
  if (row.status === "inferred") {
    return state.printingId === row.printing?.id ? "Suggested by PSL" : "Changed by you";
  }
  return row.status === "ambiguous" && state.printingId !== null ? "Chosen by you" : null;
}

// The import's "Showing X–Y of Z" line, with Previous / Next past one page; page is zero-based and within range.
// With a noun it is the mockup's list footer (#702): "1–5 of 5 picks" and ‹ ›, drawn for a single page too.
export function RowPager({
  noun,
  onPageChange,
  page,
  pageSize,
  total
}: {
  // One row, such as "pick".
  noun?: string;
  onPageChange: (page: number) => void;
  page: number;
  pageSize: number;
  total: number;
}) {
  const pageCount = Math.ceil(total / pageSize);
  const first = page * pageSize;
  if (noun) {
    const range = vaultRangeOfTotal({ endIndex: Math.min(first + pageSize, total), startIndex: first, totalCount: total });
    return (
      <div className="psl-list-pager">
        <p aria-live="polite">{`${range} ${noun}${total === 1 ? "" : "s"}`}</p>
        {/* aria-disabled, as below. */}
        <button
          aria-disabled={page === 0}
          aria-label={`Previous ${noun}s`}
          className="button psl-button-icon psl-button-mini"
          onClick={() => onPageChange(Math.max(page - 1, 0))}
          type="button"
        >
          ‹
        </button>
        <button
          aria-disabled={page === pageCount - 1}
          aria-label={`Next ${noun}s`}
          className="button psl-button-icon psl-button-mini"
          onClick={() => onPageChange(Math.min(page + 1, pageCount - 1))}
          type="button"
        >
          ›
        </button>
      </div>
    );
  }
  return (
    <div className="psl-import-pager">
      <p aria-live="polite">{`Showing ${formatCount(first + 1)}–${formatCount(Math.min(first + pageSize, total))} of ${formatCount(total)}`}</p>
      {/* aria-disabled, not disabled, so focus stays on the button at the first or last page. */}
      {pageCount > 1 ? (
        <>
          <button
            aria-disabled={page === 0}
            className="button psl-vault-toolbar-button"
            onClick={() => onPageChange(Math.max(page - 1, 0))}
            type="button"
          >
            Previous
          </button>
          <button
            aria-disabled={page === pageCount - 1}
            className="button psl-vault-toolbar-button"
            onClick={() => onPageChange(Math.min(page + 1, pageCount - 1))}
            type="button"
          >
            Next
          </button>
        </>
      ) : null}
    </div>
  );
}

// Review of a ready preview: filters, pages, printing choices and exclusions are local, so nothing here calls the API.
export function ImportPreviewReview({
  destinationLabel,
  heading: Heading = "h3",
  headingRef,
  onRowStatesChange,
  preview,
  rowStates
}: {
  destinationLabel: string | undefined;
  // h2 in the Import's own window, which has no pop-up title (#684).
  heading?: "h2" | "h3";
  headingRef: Ref<HTMLHeadingElement>;
  onRowStatesChange: (next: ImportRowState[]) => void;
  preview: ImportPreview;
  rowStates: ImportRowState[];
}) {
  const [filter, setFilter] = useState<RowStatus | "all">("all");
  const [page, setPage] = useState(0);
  const [bulkMessage, setBulkMessage] = useState("");
  const activeFilterRef = useRef<HTMLButtonElement>(null);

  // Rows can share a line number, so a row is its position in the preview.
  const entries = preview.rows.map((row, position) => ({ row, position, state: rowStates[position] }));
  // The Excluded/Unsupported filter follows the user's exclusions; the others follow the backend status.
  const matches = (entry: (typeof entries)[number], status: RowStatus) =>
    entry.row.status === status || (status === "unsupported" && entry.state.excluded);
  const rows = filter === "all" ? entries : entries.filter((entry) => matches(entry, filter));
  const pageCount = Math.ceil(rows.length / PAGE_SIZE);
  // Restoring rows can shrink the Excluded/Unsupported filter below the current page.
  const currentPage = Math.min(page, Math.max(pageCount - 1, 0));
  const first = currentPage * PAGE_SIZE;
  const pageRows = rows.slice(first, first + PAGE_SIZE);
  const worksheetName = preview.worksheets.find((sheet) => sheet.index === preview.selectedWorksheet)?.name;
  const filters = [
    { value: "all" as const, label: "All", count: preview.totalRows },
    ...STATUS_ORDER.map((status) => ({
      value: status,
      label: STATUSES[status].filter,
      count:
        status === "unsupported"
          ? entries.filter((entry) => matches(entry, status)).length
          : preview.counts[STATUSES[status].count]
    }))
  ];
  const readiness = importReadiness(preview, rowStates);
  let readinessText = `Ready: ${countLabel(readiness.included, "row")} to import.`;
  if (readiness.included === 0) {
    readinessText = "Not ready: include at least one row.";
  } else if (!readiness.ready) {
    readinessText = `Not ready: ${countLabel(readiness.blocking, "row")} to resolve. Choose a printing or exclude each one.`;
  }

  function chooseFilter(next: RowStatus | "all") {
    setFilter(next);
    setPage(0);
  }

  // Changes stay in the wizard's row states; the preview itself is never written.
  function updateRow(position: number, change: Partial<ImportRowState>) {
    onRowStatesChange(rowStates.map((state, index) => (index === position ? { ...state, ...change } : state)));
  }

  function setIncluded(event: ChangeEvent<HTMLInputElement>, position: number) {
    const box = event.currentTarget;
    flushSync(() => updateRow(position, { excluded: !box.checked }));
    // A restored row can leave the Excluded/Unsupported filter; keep focus in the dialog.
    if (!box.isConnected) {
      activeFilterRef.current?.focus();
    }
  }

  // Excludes the rows that block readiness; each stays listed and can be included again.
  function excludeBlockingRows() {
    const next = rowStates.map((state, position) =>
      rowBlocksImport(preview.rows[position], state, preview.destination) ? { ...state, excluded: true } : state
    );
    const count = next.filter((state, position) => state !== rowStates[position]).length;
    onRowStatesChange(next);
    setBulkMessage(`Excluded ${countLabel(count, "row")} that could not be imported yet. Use the Include checkbox to restore a row.`);
  }

  return (
    <div className="psl-import-wizard psl-import-review">
      <Heading className="psl-import-step-heading" ref={headingRef} tabIndex={-1}>
        Review import preview
      </Heading>
      <dl className="psl-import-summary">
        <div>
          <dt>Source</dt>
          <dd>{preview.filename ?? "Pasted text"}</dd>
        </div>
        <div>
          <dt>Format</dt>
          <dd>{preview.sourceFormat === "text" ? "Pasted text" : preview.sourceFormat.toUpperCase()}</dd>
        </div>
        {preview.providerHint !== null ? (
          <div>
            <dt>Provider</dt>
            <dd>{preview.providerHint}</dd>
          </div>
        ) : null}
        {worksheetName !== undefined ? (
          <div>
            <dt>Worksheet</dt>
            <dd>{worksheetName}</dd>
          </div>
        ) : null}
        <div>
          <dt>Destination</dt>
          <dd>{destinationLabel}</dd>
        </div>
        <div>
          <dt>Total rows</dt>
          <dd>{formatCount(preview.totalRows)}</dd>
        </div>
        {STATUS_ORDER.map((status) => (
          <div key={status}>
            <dt>
              <StatusLabel status={status} />
            </dt>
            <dd>{formatCount(preview.counts[STATUSES[status].count])}</dd>
          </div>
        ))}
      </dl>
      <div aria-label="Filter rows by status" className="psl-import-filters" role="group">
        {filters.map((option) => (
          <button
            aria-pressed={filter === option.value}
            className="button psl-vault-toolbar-button"
            key={option.value}
            onClick={() => chooseFilter(option.value)}
            ref={filter === option.value ? activeFilterRef : undefined}
            type="button"
          >
            {`${option.label} (${formatCount(option.count)})`}
          </button>
        ))}
      </div>
      <div className="psl-import-readiness">
        <p aria-live="polite">{readinessText}</p>
        <button className="button psl-vault-toolbar-button" onClick={excludeBlockingRows} type="button">
          Import resolved rows only
        </button>
        <p role="status">{bulkMessage}</p>
      </div>
      {rows.length === 0 ? (
        <p>No rows match this filter.</p>
      ) : (
        <>
          <div className="table-container">
            <table aria-label="Preview rows" className="table is-fullwidth is-narrow psl-import-review-table">
              <thead>
                <tr>
                  {["Line", "Qty", "Card", "Section", "Status", "Printing or details", "Include"].map((header) => (
                    <th key={header} scope="col">
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pageRows.map(({ row, position, state }) => {
                  const label = rowLabel(row);
                  const sectionReason = sectionExclusionReason(row, preview.destination);
                  // Only backend candidates can be chosen, so no other row can get an invented printing.
                  const candidates = rowCandidates(row, preview);
                  const canChoose =
                    sectionReason === null &&
                    (row.status === "ambiguous" || row.status === "inferred") &&
                    candidates.length > 0;
                  return (
                    <tr className={state.excluded ? "psl-import-row-excluded" : undefined} key={position}>
                      <td>{row.lineNumber}</td>
                      <td>{row.quantity}</td>
                      <td>{row.cardName ?? row.sourceText}</td>
                      <td>{row.section}</td>
                      <td>
                        <StatusLabel status={row.status} />
                      </td>
                      <td>
                        {canChoose ? (
                          <>
                            <span className="select is-small">
                              <select
                                aria-label={`Printing for ${label}`}
                                onChange={(event) => updateRow(position, { printingId: event.target.value || null })}
                                value={state.printingId ?? ""}
                              >
                                {row.status === "ambiguous" ? <option value="">Choose a printing</option> : null}
                                {candidates.map((candidate) => (
                                  <option key={candidate.id} value={candidate.id}>
                                    {printingOption(candidate)}
                                  </option>
                                ))}
                              </select>
                            </span>
                            <span className="psl-import-row-note">{choiceNote(row, state) ?? rowDetails(row)}</span>
                          </>
                        ) : (
                          (sectionReason ?? rowDetails(row))
                        )}
                      </td>
                      <td>
                        {/* An unsupported section never imports, so it stays excluded; its reason is in this row. */}
                        {/* The label is the box's 36px target (#684). */}
                        <label className="psl-row-checkbox">
                          <input
                            aria-label={`Include ${label}`}
                            checked={!state.excluded}
                            disabled={row.status === "unsupported" || sectionReason !== null}
                            onChange={(event) => setIncluded(event, position)}
                            type="checkbox"
                          />
                        </label>
                        {state.excluded ? <span className="psl-import-excluded">Excluded</span> : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <RowPager onPageChange={setPage} page={currentPage} pageSize={PAGE_SIZE} total={rows.length} />
        </>
      )}
    </div>
  );
}
