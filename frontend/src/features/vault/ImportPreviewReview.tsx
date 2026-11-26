import { useState, type Ref } from "react";

import type { ImportPreview } from "../../api/imports";

type PreviewRow = ImportPreview["rows"][number];
type RowStatus = PreviewRow["status"];

const PAGE_SIZE = 100;

// Summary and filter order. The symbol is decoration; the label always carries the meaning.
const STATUSES: Record<RowStatus, { count: keyof ImportPreview["counts"]; symbol: string; label: string; filter: string }> = {
  exact: { count: "exact", symbol: "✓", label: "Exact", filter: "Exact" },
  inferred: { count: "inferred", symbol: "~", label: "Inferred", filter: "Inferred" },
  ambiguous: { count: "ambiguous", symbol: "⚠", label: "Needs review", filter: "Needs review" },
  unresolved: { count: "unresolved", symbol: "✕", label: "Not found", filter: "Unresolved" },
  unsupported: { count: "unsupported", symbol: "⊘", label: "Unsupported section", filter: "Unsupported" },
  parse_error: { count: "parseError", symbol: "✕", label: "Parse error", filter: "Errors" }
};
const STATUS_ORDER = Object.keys(STATUSES) as RowStatus[];

function StatusLabel({ status }: { status: RowStatus }) {
  return (
    <span className={`psl-import-status psl-import-status-${status}`}>
      <span aria-hidden="true">{STATUSES[status].symbol}</span> {STATUSES[status].label}
    </span>
  );
}

function rowDetails(row: PreviewRow): string {
  if (row.printing) {
    const { collectorNumber, set } = row.printing;
    return `${set.name} (${set.code.toUpperCase()}) #${collectorNumber}`;
  }
  return row.status === "ambiguous" ? `${row.candidateCount} printings match` : (row.issue?.message ?? "");
}

// Read-only review of a ready preview: filters and pages are local, so nothing here calls the API.
export function ImportPreviewReview({
  destinationLabel,
  headingRef,
  preview
}: {
  destinationLabel: string | undefined;
  headingRef: Ref<HTMLHeadingElement>;
  preview: ImportPreview;
}) {
  const [filter, setFilter] = useState<RowStatus | "all">("all");
  const [page, setPage] = useState(0);

  const rows = filter === "all" ? preview.rows : preview.rows.filter((row) => row.status === filter);
  const pageCount = Math.ceil(rows.length / PAGE_SIZE);
  const first = page * PAGE_SIZE;
  const pageRows = rows.slice(first, first + PAGE_SIZE);
  const worksheetName = preview.worksheets.find((sheet) => sheet.index === preview.selectedWorksheet)?.name;
  const filters = [
    { value: "all" as const, label: "All", count: preview.totalRows },
    ...STATUS_ORDER.map((status) => ({
      value: status,
      label: STATUSES[status].filter,
      count: preview.counts[STATUSES[status].count]
    }))
  ];

  function chooseFilter(next: RowStatus | "all") {
    setFilter(next);
    setPage(0);
  }

  return (
    <div className="psl-import-wizard psl-import-review">
      <h3 className="psl-import-step-heading" ref={headingRef} tabIndex={-1}>
        Review import preview
      </h3>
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
          <dd>{preview.totalRows}</dd>
        </div>
        {STATUS_ORDER.map((status) => (
          <div key={status}>
            <dt>
              <StatusLabel status={status} />
            </dt>
            <dd>{preview.counts[STATUSES[status].count]}</dd>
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
            type="button"
          >
            {`${option.label} (${option.count})`}
          </button>
        ))}
      </div>
      {rows.length === 0 ? (
        <p>No rows match this filter.</p>
      ) : (
        <>
          <div className="table-container">
            <table aria-label="Preview rows" className="table is-fullwidth is-narrow psl-import-review-table">
              <thead>
                <tr>
                  {["Line", "Qty", "Card", "Section", "Status", "Printing or details"].map((header) => (
                    <th key={header} scope="col">
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {/* Rows can share a line number, so key by position in the filtered list. */}
                {pageRows.map((row, index) => (
                  <tr key={first + index}>
                    <td>{row.lineNumber}</td>
                    <td>{row.quantity}</td>
                    <td>{row.cardName ?? row.sourceText}</td>
                    <td>{row.section}</td>
                    <td>
                      <StatusLabel status={row.status} />
                    </td>
                    <td>{rowDetails(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="psl-import-pager">
            <p aria-live="polite">{`Showing ${first + 1}–${first + pageRows.length} of ${rows.length}`}</p>
            {/* aria-disabled, not disabled, so focus stays on the button at the first or last page. */}
            {pageCount > 1 ? (
              <>
                <button
                  aria-disabled={page === 0}
                  className="button psl-vault-toolbar-button"
                  onClick={() => setPage(Math.max(page - 1, 0))}
                  type="button"
                >
                  Previous
                </button>
                <button
                  aria-disabled={page === pageCount - 1}
                  className="button psl-vault-toolbar-button"
                  onClick={() => setPage(Math.min(page + 1, pageCount - 1))}
                  type="button"
                >
                  Next
                </button>
              </>
            ) : null}
          </div>
        </>
      )}
      <p>Choosing printings and importing come in a later step.</p>
    </div>
  );
}
