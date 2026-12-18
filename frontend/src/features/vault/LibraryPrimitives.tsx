import { Columns3, Grid2X2, List, Rows3, Rows4, Table2 } from "lucide-react";
import type { ReactNode } from "react";

export type LibraryView = "grid" | "table" | "list";
export type LibraryDensity = "small" | "large";

interface LibraryHeadingRowProps {
  actions?: ReactNode;
  itemCount?: ReactNode;
  title: ReactNode;
}

export function LibraryHeadingRow({ actions, itemCount, title }: LibraryHeadingRowProps) {
  return (
    <div className="psl-library-heading-row">
      <div className="psl-library-heading-content">
        <h2 className="psl-library-heading-title">{title}</h2>
        {itemCount !== undefined && itemCount !== null ? (
          <span className="psl-library-heading-count">{itemCount}</span>
        ) : null}
      </div>
      {actions ? <div className="psl-library-heading-actions">{actions}</div> : null}
    </div>
  );
}

interface LibraryToolbarProps {
  ariaLabel?: string;
  children: ReactNode;
}

export function LibraryToolbar({ ariaLabel = "Library toolbar", children }: LibraryToolbarProps) {
  return (
    <div aria-label={ariaLabel} className="psl-library-toolbar" role="toolbar">
      {children}
    </div>
  );
}

interface LibraryViewToggleProps {
  // The option beside Grid: libraries offer a table, the active deck a grouped list.
  alternateView?: "table" | "list";
  ariaLabel?: string;
  onChange: (view: LibraryView) => void;
  value: LibraryView;
}

export function LibraryViewToggle({
  alternateView = "table",
  ariaLabel = "Library view",
  onChange,
  value
}: LibraryViewToggleProps) {
  const alternateLabel = alternateView === "list" ? "List view" : "Table view";
  const AlternateIcon = alternateView === "list" ? List : Table2;

  return (
    <div aria-label={ariaLabel} className="psl-library-toggle-group" role="group">
      <button
        aria-label="Grid view"
        aria-pressed={value === "grid"}
        className="psl-library-toggle-button"
        onClick={() => onChange("grid")}
        title="Grid view"
        type="button"
      >
        <Grid2X2 aria-hidden="true" size={15} />
        <span className="is-sr-only">Grid view</span>
      </button>
      <button
        aria-label={alternateLabel}
        aria-pressed={value === alternateView}
        className="psl-library-toggle-button"
        onClick={() => onChange(alternateView)}
        title={alternateLabel}
        type="button"
      >
        <AlternateIcon aria-hidden="true" size={15} />
        <span className="is-sr-only">{alternateLabel}</span>
      </button>
    </div>
  );
}

interface LibraryColumnChooserProps<TColumnId extends string> {
  // The optional columns, in display order; always-shown columns are not listed.
  columns: readonly { id: TColumnId; label: string }[];
  hiddenColumns: readonly TColumnId[];
  onToggleColumn: (id: TColumnId) => void;
}

export function LibraryColumnChooser<TColumnId extends string>({
  columns,
  hiddenColumns,
  onToggleColumn
}: LibraryColumnChooserProps<TColumnId>) {
  return (
    <details className="psl-deck-library-columns">
      {/* An icon button beside the view toggle, as the mockup draws it (#788). */}
      <summary aria-label="Columns" className="button is-small psl-button-icon" title="Columns">
        <Columns3 aria-hidden="true" size={15} />
        <span className="is-sr-only">Columns</span>
      </summary>
      <fieldset className="psl-deck-library-columns-menu">
        <legend>Show columns</legend>
        {columns.map((column) => (
          <label className="checkbox" key={column.id}>
            <input
              checked={!hiddenColumns.includes(column.id)}
              className="psl-checkbox"
              onChange={() => onToggleColumn(column.id)}
              type="checkbox"
            />{" "}
            {column.label}
          </label>
        ))}
      </fieldset>
    </details>
  );
}

interface LibraryDensityToggleProps {
  ariaLabel?: string;
  disabled?: boolean;
  onChange: (density: LibraryDensity) => void;
  value: LibraryDensity;
}

export function LibraryDensityToggle({
  ariaLabel = "Library density",
  disabled = false,
  onChange,
  value
}: LibraryDensityToggleProps) {
  return (
    <div aria-label={ariaLabel} className="psl-library-toggle-group" role="group">
      <button
        aria-label="Small density"
        aria-pressed={value === "small"}
        className="psl-library-toggle-button"
        disabled={disabled}
        onClick={() => onChange("small")}
        title="Small density"
        type="button"
      >
        <Rows3 aria-hidden="true" size={15} />
        <span className="is-sr-only">Small density</span>
      </button>
      <button
        aria-label="Large density"
        aria-pressed={value === "large"}
        className="psl-library-toggle-button"
        disabled={disabled}
        onClick={() => onChange("large")}
        title="Large density"
        type="button"
      >
        <Rows4 aria-hidden="true" size={15} />
        <span className="is-sr-only">Large density</span>
      </button>
    </div>
  );
}
