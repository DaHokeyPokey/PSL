import { describe, expect, it } from "vitest";

import type { ImportDestination, ImportPreview } from "../../../src/api/imports";
import {
  importCommitRows,
  importedPrintingRows,
  importReadiness,
  initialRowStates,
  rowCandidates,
  sectionExclusionReason,
  type ImportRowState
} from "../../../src/features/vault/importReconciliation";

type PreviewRow = ImportPreview["rows"][number];

function printing(id: string): NonNullable<PreviewRow["printing"]> {
  return {
    id,
    name: "Printing",
    collectorNumber: "1",
    finishes: ["nonfoil"],
    rarity: "common",
    set: {
      id: "set-m10",
      code: "m10",
      name: "Magic 2010",
      releasedAt: null,
      iconSvgUri: null,
      groupCode: null,
      groupName: null
    }
  };
}

function row(status: PreviewRow["status"], overrides: Partial<PreviewRow> = {}): PreviewRow {
  return {
    lineNumber: 1,
    status,
    issue: null,
    sourceText: "1 Card",
    quantity: 1,
    cardName: "Card",
    section: null,
    setCode: null,
    collectorNumber: null,
    scryfallId: null,
    finishHint: null,
    sourceMetadata: {},
    printing: null,
    candidateSet: null,
    candidateCount: 0,
    ...overrides
  };
}

function preview(rows: PreviewRow[], destination: ImportDestination = "profile_vault"): ImportPreview {
  return {
    destination,
    sourceFormat: "text",
    filename: null,
    providerHint: null,
    status: "ready",
    selectedWorksheet: null,
    worksheets: [],
    totalRows: rows.length,
    counts: { exact: 0, inferred: 0, ambiguous: 0, unresolved: 0, unsupported: 0, parseError: 0 },
    rows,
    candidateSets: CANDIDATE_SETS
  };
}

// Rows point at these by index, as the backend lists each card's candidates once (#584).
const CANDIDATE_SETS = [
  [printing("inferred-1"), printing("inferred-2")],
  [printing("ambiguous-1"), printing("ambiguous-2")]
];

const EXACT = row("exact", { printing: printing("exact-1") });
const INFERRED = row("inferred", {
  printing: printing("inferred-1"),
  candidateSet: 0,
  candidateCount: 2
});
const AMBIGUOUS = row("ambiguous", { candidateSet: 1, candidateCount: 2 });
const UNRESOLVED = row("unresolved");
// A backend printing on a row that cannot import must never become a choice.
const UNSUPPORTED = row("unsupported", { printing: printing("unsupported-1") });
const PARSE_ERROR = row("parse_error");

const included = (printingId: string | null): ImportRowState => ({ excluded: false, printingId });
const excluded = (printingId: string | null): ImportRowState => ({ excluded: true, printingId });

describe("import row reconciliation", () => {
  it("reads a row's candidates from the preview's shared candidate sets", () => {
    const rows = [INFERRED, AMBIGUOUS, { ...AMBIGUOUS, lineNumber: 2 }, EXACT];

    expect(rows.map((item) => rowCandidates(item, preview(rows)).map((option) => option.id))).toEqual([
      ["inferred-1", "inferred-2"],
      ["ambiguous-1", "ambiguous-2"],
      ["ambiguous-1", "ambiguous-2"],
      []
    ]);
  });

  it("starts exact and inferred rows on the backend printing, ambiguous rows unchosen, and unsupported rows excluded", () => {
    expect(initialRowStates(preview([EXACT, INFERRED, AMBIGUOUS, UNRESOLVED, UNSUPPORTED, PARSE_ERROR]))).toEqual([
      included("exact-1"),
      included("inferred-1"),
      included(null),
      included(null),
      excluded(null),
      included(null)
    ]);
  });

  it("is ready only when some row is included and every included row has a printing it can import", () => {
    const rows = [EXACT, AMBIGUOUS, UNRESOLVED, UNSUPPORTED, PARSE_ERROR];

    expect(importReadiness(preview(rows), initialRowStates(preview(rows)))).toEqual({
      ready: false,
      included: 4,
      blocking: 3
    });
    expect(
      importReadiness(preview(rows), [
        included("exact-1"),
        included("ambiguous-2"),
        excluded(null),
        excluded(null),
        excluded(null)
      ])
    ).toEqual({ ready: true, included: 2, blocking: 0 });
    // Nothing included is never ready, even though nothing blocks.
    expect(importReadiness(preview([EXACT]), [excluded("exact-1")])).toEqual({ ready: false, included: 0, blocking: 0 });
  });

  it("blocks an included unsupported, unresolved or parse-error row even when it carries a printing id", () => {
    const rows = [UNSUPPORTED, UNRESOLVED, PARSE_ERROR];

    expect(importReadiness(preview(rows), [included("unsupported-1"), included("x"), included("y")])).toEqual({
      ready: false,
      included: 3,
      blocking: 3
    });
  });

  it("lets a deck import a suggested printing but makes the Vault ask the user to choose one", () => {
    const rows = [EXACT, INFERRED];
    const suggested = [included("exact-1"), included("inferred-1")];
    const changed = [included("exact-1"), included("inferred-2")];

    expect(importReadiness(preview(rows, "profile_deck"), suggested).ready).toBe(true);
    expect(importReadiness(preview(rows, "profile_deck"), changed).ready).toBe(true);
    expect(importReadiness(preview(rows, "profile_vault"), suggested)).toEqual({ ready: false, included: 2, blocking: 1 });
    expect(importReadiness(preview(rows, "profile_vault"), changed).ready).toBe(true);
  });

  it("starts deck rows outside the mainboard and commander excluded with a reason, but leaves Vault rows alone", () => {
    const sections = ["mainboard", "commander", "sideboard", "maybeboard", "collection", "unknown"] as const;
    const rows = [...sections.map((section) => ({ ...EXACT, section })), PARSE_ERROR];

    expect(initialRowStates(preview(rows, "profile_deck")).map((state) => state.excluded)).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
      // A parse error has no section; it still blocks instead of starting excluded.
      false
    ]);
    expect(rows.map((item) => sectionExclusionReason(item, "profile_deck"))).toEqual([
      null,
      null,
      "Rows in the sideboard section aren't added to a Profile Deck.",
      "Rows in the maybeboard section aren't added to a Profile Deck.",
      "Rows in the collection section aren't added to a Profile Deck.",
      "Rows in the unknown section aren't added to a Profile Deck.",
      null
    ]);
    expect(initialRowStates(preview(rows, "profile_vault")).every((state) => !state.excluded)).toBe(true);
    expect(rows.every((item) => sectionExclusionReason(item, "profile_vault") === null)).toBe(true);
    // Included anyway, such a row blocks a deck import, because the deck commit rejects it.
    const sideboard = { ...EXACT, section: "sideboard" as const };
    expect(importReadiness(preview([sideboard], "profile_deck"), [included("exact-1")]).ready).toBe(false);
  });

  it("commits only included rows, each on the printing the user settled on, with its line, quantity, section and finish hint", () => {
    const rows = [
      { ...EXACT, finishHint: "foil", lineNumber: 1, quantity: 4, section: "mainboard" as const },
      { ...AMBIGUOUS, lineNumber: 2, quantity: 2, section: "commander" as const },
      { ...UNRESOLVED, lineNumber: 3 }
    ];

    expect(importCommitRows(preview(rows), [included("exact-1"), included("ambiguous-2"), excluded(null)])).toEqual([
      { cardPrintingId: "exact-1", finishHint: "foil", lineNumber: 1, quantity: 4, section: "mainboard" },
      { cardPrintingId: "ambiguous-2", finishHint: null, lineNumber: 2, quantity: 2, section: "commander" }
    ]);
  });

  it("hands Weekly Add each included row's chosen printing with its quantity and finish hint", () => {
    const rows = [
      { ...EXACT, quantity: 4, finishHint: "foil" },
      { ...AMBIGUOUS, quantity: 2 },
      { ...AMBIGUOUS, quantity: 3 },
      { ...EXACT, quantity: 5 },
      UNRESOLVED
    ];
    const states = [included("exact-1"), included("ambiguous-2"), included(null), excluded("exact-1"), included(null)];

    expect(importedPrintingRows(preview(rows, "season_weekly_add"), states)).toEqual([
      { finishHint: "foil", printing: printing("exact-1"), quantity: 4 },
      { finishHint: null, printing: printing("ambiguous-2"), quantity: 2 }
    ]);
  });
});
