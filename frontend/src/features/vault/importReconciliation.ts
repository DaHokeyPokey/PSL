import type { ImportCommitRow, ImportDeckCommitPayload, ImportDestination, ImportPreview } from "../../api/imports";

type PreviewRow = ImportPreview["rows"][number];
type Printing = NonNullable<PreviewRow["printing"]>;

// The user's reconciliation of one preview row, kept by the row's position in `preview.rows`.
export type ImportRowState = { excluded: boolean; printingId: string | null };

// A row confirmed into Weekly Add (#248): the printing the user settled on, its quantity and finish hint.
export type ImportedPrintingRow = { finishHint: string | null; printing: Printing; quantity: number };

// Rows that can never import, whatever printing id they carry.
const UNIMPORTABLE: readonly PreviewRow["status"][] = ["unresolved", "parse_error", "unsupported"];
// The deck commit rejects the whole import for a row from any other section (AID-096).
const DECK_SECTIONS: readonly (PreviewRow["section"] & string)[] = ["mainboard", "commander"];

// Why a row can never import into this destination because of its section, or null when its section is fine.
// A parse error has no section, and it already never imports.
export function sectionExclusionReason(row: PreviewRow, destination: ImportDestination): string | null {
  if (destination !== "profile_deck" || row.section === null || DECK_SECTIONS.includes(row.section)) {
    return null;
  }
  return `Rows in the ${row.section} section aren't added to a Profile Deck.`;
}

// A row's candidate printings; the preview lists each card's candidates once for every row naming it (#584).
export function rowCandidates(row: PreviewRow, preview: ImportPreview): Printing[] {
  return row.candidateSet === null ? [] : (preview.candidateSets[row.candidateSet] ?? []);
}

// Exact and inferred rows start on the backend printing, ambiguous rows unchosen,
// and unsupported rows, or rows from a section the destination rejects, excluded.
export function initialRowStates(preview: ImportPreview): ImportRowState[] {
  return preview.rows.map((row) => ({
    excluded: row.status === "unsupported" || sectionExclusionReason(row, preview.destination) !== null,
    printingId: row.status === "exact" || row.status === "inferred" ? (row.printing?.id ?? null) : null
  }));
}

// True for an included row the destination cannot import as it stands.
export function rowBlocksImport(row: PreviewRow, state: ImportRowState, destination: ImportDestination): boolean {
  if (state.excluded) {
    return false;
  }
  if (state.printingId === null || UNIMPORTABLE.includes(row.status) || sectionExclusionReason(row, destination)) {
    return true;
  }
  // The Vault records ownership, so it takes no suggested printing on trust: the user must pick one.
  return destination === "profile_vault" && row.status === "inferred" && state.printingId === row.printing?.id;
}

export function importReadiness(
  preview: ImportPreview,
  states: readonly ImportRowState[]
): { ready: boolean; included: number; blocking: number } {
  let included = 0;
  let blocking = 0;
  preview.rows.forEach((row, position) => {
    const state = states[position];
    if (state && !state.excluded) {
      included += 1;
      blocking += rowBlocksImport(row, state, preview.destination) ? 1 : 0;
    }
  });
  return { ready: included > 0 && blocking === 0, included, blocking };
}

// The rows a commit sends: included rows only, on the printing the user settled on. The Vault commit ignores
// `section`, and the deck commit `finishHint`.
export function importCommitRows(
  preview: ImportPreview,
  states: readonly ImportRowState[]
): Array<ImportDeckCommitPayload["rows"][number] & Pick<ImportCommitRow, "finishHint">> {
  return preview.rows.flatMap((row, position) => {
    const state = states[position];
    if (!state || state.excluded || state.printingId === null) {
      return [];
    }
    // Only parse errors lack a quantity or section, and readiness never lets one through.
    return [
      {
        cardPrintingId: state.printingId,
        finishHint: row.finishHint,
        lineNumber: row.lineNumber,
        quantity: row.quantity ?? 0,
        section: row.section ?? "unknown"
      }
    ];
  });
}

// The included rows with their chosen printing's details, which only the preview carries; Weekly Add has no commit.
export function importedPrintingRows(preview: ImportPreview, states: readonly ImportRowState[]): ImportedPrintingRow[] {
  return preview.rows.flatMap((row, position) => {
    const state = states[position];
    const printing = [row.printing, ...rowCandidates(row, preview)].find(
      (option): option is Printing => option !== null && option.id === state?.printingId
    );
    return state && !state.excluded && printing
      ? [{ finishHint: row.finishHint, printing, quantity: row.quantity ?? 0 }]
      : [];
  });
}
