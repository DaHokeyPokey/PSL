import { apiDownload, apiFetch, type ApiDownload } from "./client";
import { normalizeProfileDeckEnvelope, type ProfileDeckSummary } from "./decks";
import type { components, operations } from "./generated/openapi";
import { normalizeProfileVaultEnvelope, type ProfileVaultDetail } from "./profile";

const INVALID_IMPORT_RESPONSE = "Invalid import response.";

type Schemas = components["schemas"];
type FilePreviewQuery =
  operations["preview_file_import_api_v1_imports_preview_file_post"]["parameters"]["query"];

type CamelCase<Key extends string> = Key extends `${infer Head}_${infer Tail}`
  ? `${Head}${Capitalize<CamelCase<Tail>>}`
  : Key;

// The generated snake_case schema with camelCase keys, so the preview is never re-typed by hand.
type CamelCased<Value> = Value extends readonly (infer Item)[]
  ? CamelCased<Item>[]
  : Value extends object
    ? { [Key in keyof Value as Key extends string ? CamelCase<Key> : Key]: CamelCased<Value[Key]> }
    : Value;

export type ImportDestination = Schemas["ImportDestination"];
export type ImportPreview = CamelCased<Schemas["ImportPreviewResponse"]>;
export type ImportCommitRow = CamelCased<Schemas["ImportCommitRow"]>;
export type ImportDeckCommitPayload = CamelCased<Schemas["ImportDeckCommitRequest"]>;

// A Weekly Add preview (`season_weekly_add`) also sends its season, whose sets the rows are matched to.
export async function previewImportText(
  destination: ImportDestination,
  text: string,
  seasonId?: string
): Promise<ImportPreview> {
  const body: Schemas["ImportTextPreviewRequest"] = { destination, text, season_id: seasonId };
  const response = await apiFetch<unknown>("/imports/preview", { body, method: "POST" });
  return normalizePreviewEnvelope(response);
}

// The backend reads the raw file bytes, not a multipart form; `worksheet` picks an XLSX sheet.
export async function previewImportFile(
  destination: ImportDestination,
  file: File,
  worksheet?: FilePreviewQuery["worksheet"],
  seasonId?: string
): Promise<ImportPreview> {
  const query = new URLSearchParams({ destination, filename: file.name });
  if (worksheet !== undefined && worksheet !== null) {
    query.set("worksheet", String(worksheet));
  }
  if (seasonId) {
    query.set("season_id", seasonId);
  }
  const response = await apiFetch<unknown>(`/imports/preview/file?${query.toString()}`, {
    body: file,
    headers: { "Content-Type": "application/octet-stream" },
    method: "POST"
  });
  return normalizePreviewEnvelope(response);
}

export async function commitImportToProfileVault(
  rows: ImportCommitRow[]
): Promise<ProfileVaultDetail> {
  // The Vault keeps the file's finish (#577); a deck keeps none.
  const body: Schemas["ImportCommitRequest"] = {
    rows: rows.map((row) => ({ ...commitRowBody(row), finish_hint: row.finishHint ?? null }))
  };
  const response = await apiFetch<unknown>("/imports/commit/profile-vault", {
    body,
    method: "POST"
  });
  return normalizeProfileVaultEnvelope(response);
}

export async function commitImportToProfileDeck(
  payload: ImportDeckCommitPayload
): Promise<ProfileDeckSummary> {
  const body: Schemas["ImportDeckCommitRequest"] = {
    minimum_legal_card_count: payload.minimumLegalCardCount,
    name: payload.name,
    rows: payload.rows.map((row) => ({ ...commitRowBody(row), section: row.section }))
  };
  const response = await apiFetch<unknown>("/imports/commit/profile-deck", {
    body,
    method: "POST"
  });
  return normalizeProfileDeckEnvelope(response);
}

export type ExportFormat = Schemas["ExportFormat"];

// What an export reads (#274): always the signed-in player's own Vault, deck or Season Pool.
export type ExportTarget =
  | { kind: "profile-vault" }
  | { kind: "profile-deck"; deckId: string }
  | { kind: "season-pool"; seasonId: string }
  | { kind: "season-deck"; seasonId: string; deckId: string };

export function downloadExport(target: ExportTarget, format: ExportFormat): Promise<ApiDownload> {
  return apiDownload(`${exportPath(target)}/download?${new URLSearchParams({ format }).toString()}`);
}

function exportPath(target: ExportTarget): string {
  switch (target.kind) {
    case "profile-vault":
      return "/profile/me/vault";
    case "profile-deck":
      return `/profile/me/decks/${encodeURIComponent(target.deckId)}`;
    case "season-pool":
      return `/seasons/${encodeURIComponent(target.seasonId)}/card-pool`;
    case "season-deck":
      return `/seasons/${encodeURIComponent(target.seasonId)}/decks/${encodeURIComponent(target.deckId)}`;
  }
}

function commitRowBody(row: ImportCommitRow): Schemas["ImportCommitRow"] {
  return {
    card_printing_id: row.cardPrintingId,
    line_number: row.lineNumber,
    quantity: row.quantity
  };
}

function normalizePreviewEnvelope(response: unknown): ImportPreview {
  if (!isRecord(response) || !isRecord(response.preview)) {
    throw new Error(INVALID_IMPORT_RESPONSE);
  }
  return camelCaseKeys(response.preview) as ImportPreview;
}

function camelCaseKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(camelCaseKeys);
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key.replace(/_([a-z0-9])/g, (_match, letter: string) => letter.toUpperCase()),
      // Its keys are source labels (data), not schema fields, so they stay as sent.
      key === "source_metadata" ? item : camelCaseKeys(item)
    ])
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
