import type { ImportDestination, ImportPreview } from "../../api/imports";

type PreviewRow = ImportPreview["rows"][number];

// The user's reconciliation of one preview row, kept by the row's position in `preview.rows`.
export type ImportRowState = { excluded: boolean; printingId: string | null };

// Rows that can never import, whatever printing id they carry.
const UNIMPORTABLE: readonly PreviewRow["status"][] = ["unresolved", "parse_error", "unsupported"];

// Exact and inferred rows start on the backend printing, ambiguous rows unchosen, unsupported rows excluded.
export function initialRowStates(preview: ImportPreview): ImportRowState[] {
  return preview.rows.map((row) => ({
    excluded: row.status === "unsupported",
    printingId: row.status === "exact" || row.status === "inferred" ? (row.printing?.id ?? null) : null
  }));
}

// True for an included row the destination cannot import as it stands.
export function rowBlocksImport(row: PreviewRow, state: ImportRowState, destination: ImportDestination): boolean {
  if (state.excluded) {
    return false;
  }
  if (state.printingId === null || UNIMPORTABLE.includes(row.status)) {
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
