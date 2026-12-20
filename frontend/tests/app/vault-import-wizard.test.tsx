import { createRef, useState, type ComponentProps } from "react";
import { describe, expect, it, onTestFinished, vi, type Mock } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { confirmStep } from "../confirmStep";
import { browserCascadedValue, cascadedValue, DESKTOP_VIEWPORT, PHONE_VIEWPORT } from "../cssCascade";
import { headingProblems } from "../headings";
import { switchLocale } from "../locale";
import { MemoryRouter } from "react-router-dom";

import { normalizeProfileDeckEnvelope } from "../../src/api/decks";
import { previewImportText, type ImportPreview } from "../../src/api/imports";
import { PAGE_ID } from "../../src/app/viewerWindows";
import { AppRoutes } from "../../src/routes/AppRoutes";
import { ImportPreviewReview } from "../../src/features/vault/ImportPreviewReview";
import { ImportWizardDialog } from "../../src/features/vault/ImportWizardDialog";
import { initialRowStates } from "../../src/features/vault/importReconciliation";
import {
  addSearchCardToVault,
  BASE_LIGHTNING_BOLT_CARD,
  dragSelectedTileToTarget,
  findNamedCardTile,
  jsonResponse,
  normalizedAppStyles,
  openDeckFromHome,
  openSourceFromHome,
  PROFILE_VAULT_LIGHTNING_BOLT_CARD,
  PROFILE_VAULT_SERRA_ANGEL_CARD,
  profileDeckDetailEnvelope,
  profileDeckEnvelope,
  profileVaultEnvelope,
  renderSeasonVaultRoute,
  renderVaultRoute,
  requestUrl,
  searchPaneCards,
  vaultRouteFetch
} from "./vault-test-support";

type FetchMock = Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;

function previewEnvelope(overrides: Record<string, unknown> = {}): unknown {
  return {
    preview: {
      destination: "profile_vault",
      source_format: "text",
      filename: null,
      provider_hint: null,
      status: "ready",
      selected_worksheet: null,
      worksheets: [],
      total_rows: 3,
      counts: { exact: 3, inferred: 0, ambiguous: 0, unresolved: 0, unsupported: 0, parse_error: 0 },
      rows: [],
      candidate_sets: [],
      ...overrides
    }
  };
}

function mockPreviewFetch(
  response: () => Response | Promise<Response> = () => jsonResponse(previewEnvelope())
): FetchMock {
  const fetchMock: FetchMock = vi.fn(async () => response());
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

function expectNoCommitRequest(fetchMock: FetchMock) {
  const commitRequests = fetchMock.mock.calls.filter(([input]) => String(input).includes("/imports/commit"));
  expect(commitRequests).toEqual([]);
}

type WizardProps = Partial<ComponentProps<typeof ImportWizardDialog>>;

function renderWizard(props: WizardProps = {}) {
  render(
    <>
      <ImportWizardDialog
        onClose={vi.fn()}
        onDeckImported={vi.fn()}
        onOpenDeck={vi.fn()}
        onVaultImported={vi.fn()}
        vaultIsDirty={false}
        {...props}
      />
      {/* A page control after the dialog, so a focus-trap leak has somewhere to go. */}
      <button type="button">Outside the dialog</button>
    </>
  );
  return screen.getByRole("dialog", { name: "Import cards" });
}

// Starts an XLSX preview to My Vault whose response waits until the test resolves it.
async function startPendingFilePreview(user: ReturnType<typeof userEvent.setup>) {
  let resolvePreview: (response: Response) => void = () => undefined;
  const fetchMock = mockPreviewFetch(
    () =>
      new Promise<Response>((resolve) => {
        resolvePreview = resolve;
      })
  );
  const dialog = renderWizard();
  await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
  await user.upload(within(dialog).getByLabelText("Choose a file"), new File(["x"], "book.xlsx"));
  await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
  await user.click(previewButton(dialog));
  return { dialog, fetchMock, resolvePreview: (response: Response) => resolvePreview(response) };
}

function previewButton(dialog: HTMLElement): HTMLButtonElement {
  return within(dialog).getByRole("button", { name: "Preview import" }) as HTMLButtonElement;
}

const BOOK_URL = "/api/v1/imports/preview/file?destination=profile_vault&filename=book.xlsx";

function worksheetRequiredResponse(worksheets: { index: number; name: string }[]): Response {
  return jsonResponse(
    previewEnvelope({ filename: "book.xlsx", source_format: "xlsx", status: "worksheet_required", total_rows: 0, worksheets })
  );
}

// Previews book.xlsx to My Vault and waits for the worksheet step; each request takes the next queued response.
async function openWorksheetStep(user: ReturnType<typeof userEvent.setup>, responses: (Response | Promise<Response>)[]) {
  const fetchMock = mockPreviewFetch(() => responses.shift() ?? jsonResponse({}));
  const dialog = renderWizard();
  const file = new File(["x"], "book.xlsx");
  await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
  await user.upload(within(dialog).getByLabelText("Choose a file"), file);
  await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
  await user.click(previewButton(dialog));
  await within(dialog).findByRole("heading", { name: "Choose a worksheet" });
  return { dialog, fetchMock, file };
}

function worksheetRadios(dialog: HTMLElement): HTMLInputElement[] {
  const group = within(dialog).getByRole("radiogroup", { name: "Worksheet" });
  return within(group).getAllByRole("radio") as HTMLInputElement[];
}

function checkedWorksheets(dialog: HTMLElement): boolean[] {
  return worksheetRadios(dialog).map((radio) => radio.checked);
}

function continueButton(dialog: HTMLElement): HTMLButtonElement {
  return within(dialog).getByRole("button", { name: "Continue" }) as HTMLButtonElement;
}

function requestUrls(fetchMock: FetchMock): string[] {
  return fetchMock.mock.calls.map(([input]) => String(input));
}

const REVIEW_HEADING = "Review import preview";
const NO_COUNTS = { exact: 0, inferred: 0, ambiguous: 0, unresolved: 0, unsupported: 0, parse_error: 0 };

function previewRow(lineNumber: number, status: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    line_number: lineNumber,
    status,
    issue: null,
    source_text: `1 Card ${lineNumber}`,
    quantity: 1,
    card_name: `Card ${lineNumber}`,
    section: null,
    set_code: null,
    collector_number: null,
    scryfall_id: null,
    finish_hint: null,
    source_metadata: {},
    printing: null,
    candidate_set: null,
    candidate_count: 0,
    ...overrides
  };
}

function printing(setName: string, setCode: string, collectorNumber: string): Record<string, unknown> {
  return {
    id: `printing-${setCode}-${collectorNumber}`,
    name: "Printing",
    collector_number: collectorNumber,
    finishes: ["nonfoil"],
    rarity: "common",
    set: { id: `set-${setCode}`, code: setCode, name: setName, released_at: null }
  };
}

// The inferred and ambiguous rows' candidates; rows point at them by index, as the backend sends them (#584).
const MIXED_CANDIDATE_SETS = [
  [printing("Limited Edition Alpha", "lea", "54"), printing("Limited Edition Beta", "leb", "55")],
  [
    printing("Limited Edition Alpha", "lea", "294"),
    { ...printing("Limited Edition Beta", "leb", "295"), rarity: null, finishes: ["nonfoil", "foil"] }
  ]
];
// One row of each status, carrying the details that status shows.
const MIXED_ROWS = [
  previewRow(1, "exact", {
    quantity: 4,
    card_name: "Lightning Bolt",
    section: "mainboard",
    printing: printing("Magic 2010", "m10", "146")
  }),
  // An inferred row keeps its candidates, and its printing is the first of them.
  previewRow(2, "inferred", {
    quantity: 2,
    card_name: "Counterspell",
    printing: printing("Limited Edition Alpha", "lea", "54"),
    candidate_count: 2,
    candidate_set: 0
  }),
  // The backend lists at most 20 candidates, so the count can be larger than the list.
  previewRow(3, "ambiguous", {
    card_name: "Forest",
    section: "mainboard",
    candidate_count: 12,
    candidate_set: 1
  }),
  previewRow(4, "unresolved", {
    card_name: null,
    source_text: "1 ??? (ZZZ) 999",
    issue: { code: "card_not_found", message: "No card matches this row." }
  }),
  previewRow(5, "unsupported", {
    card_name: "Sol Ring",
    section: "maybeboard",
    issue: { code: "unsupported_section", message: "Maybeboard cards are not imported." }
  }),
  // A parse error has only its line number and issue.
  previewRow(6, "parse_error", {
    quantity: null,
    card_name: null,
    source_text: null,
    issue: { code: "invalid_quantity", message: "Line 6 has no valid quantity." }
  })
];
const MIXED_PREVIEW = previewEnvelope({
  total_rows: 6,
  counts: { exact: 1, inferred: 1, ambiguous: 1, unresolved: 1, unsupported: 1, parse_error: 1 },
  rows: MIXED_ROWS,
  candidate_sets: MIXED_CANDIDATE_SETS
});
const MIXED_DECK_PREVIEW = previewEnvelope({
  destination: "profile_deck",
  total_rows: 6,
  counts: { exact: 1, inferred: 1, ambiguous: 1, unresolved: 1, unsupported: 1, parse_error: 1 },
  rows: MIXED_ROWS,
  candidate_sets: MIXED_CANDIDATE_SETS
});
const ALPHA_COUNTERSPELL = "Limited Edition Alpha (LEA) #54 · common · nonfoil";
const BETA_COUNTERSPELL = "Limited Edition Beta (LEB) #55 · common · nonfoil";
const ALPHA_FOREST = "Limited Edition Alpha (LEA) #294 · common · nonfoil";
const BETA_FOREST = "Limited Edition Beta (LEB) #295 · nonfoil, foil";

// A ready preview whose rows come in status blocks, in the order given, with matching counts.
function previewOf(statusCounts: Partial<Record<keyof typeof NO_COUNTS, number>>, overrides: Record<string, unknown> = {}) {
  const statuses = Object.entries(statusCounts).flatMap(([status, count]) => Array<string>(count ?? 0).fill(status));
  return previewEnvelope({
    total_rows: statuses.length,
    counts: { ...NO_COUNTS, ...statusCounts },
    rows: statuses.map((status, index) => previewRow(index + 1, status)),
    ...overrides
  });
}

type CommitResponse = () => Response | Promise<Response>;

// Previews pasted text to My Vault and waits for the review step; each commit takes the next queued response.
async function openReviewStep(
  user: ReturnType<typeof userEvent.setup>,
  envelope: unknown,
  { commits = [], ...props }: WizardProps & { commits?: CommitResponse[] } = {}
) {
  const fetchMock: FetchMock = vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes("/imports/commit") ? (commits.shift()?.() ?? jsonResponse({})) : jsonResponse(envelope)
  );
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  const dialog = renderWizard(props);
  await user.type(within(dialog).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
  await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
  await user.click(previewButton(dialog));
  await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
  return { dialog, fetchMock };
}

function summaryPairs(dialog: HTMLElement): string[][] {
  return Array.from(dialog.querySelectorAll("dt"), (term) => [
    term.textContent ?? "",
    term.nextElementSibling?.textContent ?? ""
  ]);
}

function filterButtons(dialog: HTMLElement): HTMLButtonElement[] {
  const group = within(dialog).getByRole("group", { name: "Filter rows by status" });
  return within(group).getAllByRole("button") as HTMLButtonElement[];
}

// A control's text without its decoration, such as a filter's status symbol.
function spokenText(element: HTMLElement): string | null {
  const copy = element.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[aria-hidden='true']").forEach((node) => node.remove());
  return copy.textContent;
}

function pressedFilters(dialog: HTMLElement): (string | null)[] {
  return filterButtons(dialog)
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map(spokenText);
}

function filterButton(dialog: HTMLElement, name: string): HTMLButtonElement {
  return within(within(dialog).getByRole("group", { name: "Filter rows by status" })).getByRole("button", {
    name
  }) as HTMLButtonElement;
}

function previewTable(dialog: HTMLElement): HTMLTableElement {
  return within(dialog).getByRole("table", { name: "Preview rows" }) as HTMLTableElement;
}

// Plain DOM reads, not role queries, so the 10,000-row test stays fast.
function lineNumbers(dialog: HTMLElement): string[] {
  return Array.from(previewTable(dialog).tBodies[0]?.rows ?? [], (row) => row.cells[0]?.textContent ?? "");
}

function rangeText(dialog: HTMLElement): string | null {
  return within(dialog).getByText(/^Showing /).textContent;
}

// A row's label in its control names, such as "Forest, line 3".
function printingSelect(container: HTMLElement, rowLabel: string): HTMLSelectElement {
  return within(container).getByRole("combobox", { name: `Printing for ${rowLabel}` }) as HTMLSelectElement;
}

function includeBox(container: HTMLElement, rowLabel: string): HTMLInputElement {
  return within(container).getByRole("checkbox", { name: `Include ${rowLabel}` }) as HTMLInputElement;
}

function selectedPrinting(select: HTMLSelectElement): string | null | undefined {
  return select.selectedOptions[0]?.textContent;
}

function tableRowOf(control: HTMLElement): HTMLElement {
  const row = control.closest("tr");
  if (!row) {
    throw new Error("The control is not in a table row.");
  }
  return row;
}

function readinessText(container: HTMLElement): string | null {
  return within(container).getByText(/^(Ready|Not ready):/).textContent;
}

function includedStates(dialog: HTMLElement): boolean[] {
  return (within(previewTable(dialog)).getAllByRole("checkbox") as HTMLInputElement[]).map((box) => box.checked);
}

// A cell's text without a selector's option list, which the selector checks cover.
function visibleText(cell: HTMLElement): string | null {
  const copy = cell.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("select").forEach((select) => select.remove());
  return copy.textContent;
}

describe("Profile import wizard entry", () => {
  it("opens one import dialog from the profile Vault library actions and returns focus on cancel", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const importButton = within(vaultPanel).getByRole("button", { name: "Import" });
    await user.click(importButton);

    const dialog = screen.getByRole("dialog", { name: "Import cards" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Import cards" })).toBeNull();
    expect(document.activeElement).toBe(importButton);
  });

  it("offers no import action in the season workspace", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    const user = userEvent.setup();

    renderSeasonVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    await user.click(screen.getByRole("button", { name: "Open left Season pool" }));

    expect(screen.getByRole("region", { name: "Season pool" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Import" })).toBeNull();
  });
});

describe("Profile import wizard source step", () => {
  it("requires a destination and previews pasted text without committing", async () => {
    const fetchMock = mockPreviewFetch();
    const user = userEvent.setup();
    const dialog = renderWizard();

    const destinations = within(dialog).getByRole("radiogroup", { name: "Destination" });
    const destinationRadios = within(destinations).getAllByRole("radio") as HTMLInputElement[];
    expect(destinationRadios.map((radio) => radio.labels?.[0]?.textContent)).toEqual(["My Vault", "New Profile Deck"]);
    expect(destinationRadios.map((radio) => radio.checked)).toEqual([false, false]);

    const cardList = within(dialog).getByRole("textbox", { name: "Card list" });
    const helpId = cardList.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(helpId)?.textContent).toBe("Paste one card per line, such as 4 Lightning Bolt.");
    await user.type(cardList, "4 Lightning Bolt");
    expect(previewButton(dialog).disabled).toBe(true);

    await user.click(within(destinations).getByRole("radio", { name: "My Vault" }));
    await user.click(previewButton(dialog));

    expect(await within(dialog).findByRole("heading", { name: REVIEW_HEADING })).toBeTruthy();
    expect(summaryPairs(dialog)).toContainEqual(["Total rows", "3"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/imports/preview",
      expect.objectContaining({
        body: JSON.stringify({ destination: "profile_vault", text: "4 Lightning Bolt" }),
        method: "POST"
      })
    );
    expectNoCommitRequest(fetchMock);

    // Tab order follows the page from the focused step heading: forward to the first filter, back to the header close.
    const reviewHeading = within(dialog).getByRole("heading", { name: REVIEW_HEADING });
    expect(document.activeElement).toBe(reviewHeading);
    await user.tab();
    expect(document.activeElement).toBe(filterButton(dialog, "All (3)"));
    reviewHeading.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close import" }));

    // A preview that never went through the worksheet step goes back to the source step, inputs kept.
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Choose a source and destination" }));
    expect((within(dialog).getByRole("textbox", { name: "Card list" }) as HTMLTextAreaElement).value).toBe(
      "4 Lightning Bolt"
    );
    expect((within(dialog).getByRole("radio", { name: "My Vault" }) as HTMLInputElement).checked).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("previews a browsed file as raw bytes and lists only the supported file types", async () => {
    const fetchMock = mockPreviewFetch(() =>
      jsonResponse(previewEnvelope({ destination: "profile_deck", filename: "deck.csv", source_format: "csv" }))
    );
    const readAsText = vi.spyOn(FileReader.prototype, "readAsText");
    const user = userEvent.setup();
    const dialog = renderWizard();

    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    expect(within(dialog).queryByRole("textbox", { name: "Card list" })).toBeNull();
    const fileInput = within(dialog).getByLabelText("Choose a file") as HTMLInputElement;
    expect(fileInput.accept).toBe(".txt,.csv,.tsv,.xlsx");
    expect(within(dialog).getByText("Supported files: .txt, .csv, .tsv, .xlsx")).toBeTruthy();
    expect(dialog.textContent).not.toMatch(/\.xls\b|\.xlsm/);

    const file = new File(["4 Lightning Bolt"], "deck.csv", { type: "text/csv" });
    await user.upload(fileInput, file);
    expect(within(dialog).getByText("Selected file: deck.csv")).toBeTruthy();
    await user.click(within(dialog).getByRole("radio", { name: "New Profile Deck" }));
    await user.click(previewButton(dialog));

    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(String(url)).toBe("/api/v1/imports/preview/file?destination=profile_deck&filename=deck.csv");
    expect(init?.body).toBe(file);
    expect(readAsText).not.toHaveBeenCalled();
    expectNoCommitRequest(fetchMock);
  });

  it("rejects an unsupported extension locally and accepts supported ones in any case", async () => {
    const fetchMock = mockPreviewFetch();
    // The browser picker can bypass `accept`, so the local check must still run.
    const user = userEvent.setup({ applyAccept: false });
    const dialog = renderWizard();

    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
    await user.upload(within(dialog).getByLabelText("Choose a file"), new File(["x"], "deck.xls"));

    expect(within(dialog).getByRole("alert").textContent).toBe(
      "deck.xls is not a supported file. Choose a .txt, .csv, .tsv, or .xlsx file."
    );
    expect(within(dialog).queryByText(/^Selected file/)).toBeNull();
    expect(previewButton(dialog).disabled).toBe(true);

    await user.upload(within(dialog).getByLabelText("Choose a file"), new File(["x"], "DECK.XLSX"));
    expect(within(dialog).queryByRole("alert")).toBeNull();
    expect(within(dialog).getByText("Selected file: DECK.XLSX")).toBeTruthy();
    expect(previewButton(dialog).disabled).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("selects a dropped file, removes it, and rejects an unsupported drop", async () => {
    mockPreviewFetch();
    const user = userEvent.setup();
    const dialog = renderWizard();

    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    fireEvent.drop(within(dialog).getByRole("group", { name: "File upload" }), {
      dataTransfer: { files: [new File(["4 Lightning Bolt"], "list.txt", { type: "text/plain" })] }
    });
    expect(within(dialog).getByText("Selected file: list.txt")).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: "Remove file" }));
    expect(within(dialog).queryByText(/^Selected file/)).toBeNull();
    expect(document.activeElement).toBe(within(dialog).getByLabelText("Choose a file"));

    fireEvent.drop(within(dialog).getByRole("group", { name: "File upload" }), {
      dataTransfer: { files: [new File(["x"], "deck.xlsm")] }
    });
    expect(within(dialog).getByRole("alert").textContent).toContain("deck.xlsm is not a supported file.");
    expect(within(dialog).queryByText(/^Selected file/)).toBeNull();
  });

  it("clears the other source when switching so only the active source is sent", async () => {
    const fetchMock = mockPreviewFetch();
    const user = userEvent.setup();
    const dialog = renderWizard();

    await user.type(within(dialog).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    await user.upload(within(dialog).getByLabelText("Choose a file"), new File(["x"], "deck.csv"));
    await user.click(within(dialog).getByRole("radio", { name: "Paste text" }));

    expect((within(dialog).getByRole("textbox", { name: "Card list" }) as HTMLTextAreaElement).value).toBe("");
    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    expect(within(dialog).queryByText(/^Selected file/)).toBeNull();

    const file = new File(["x"], "fresh.tsv");
    await user.upload(within(dialog).getByLabelText("Choose a file"), file);
    await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
    await user.click(previewButton(dialog));

    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(fetchMock.mock.calls.map(([input]) => String(input))).toEqual([
      "/api/v1/imports/preview/file?destination=profile_vault&filename=fresh.tsv"
    ]);
    expect(fetchMock.mock.calls[0]?.[1]?.body).toBe(file);
  });

  it("blocks duplicate previews and freezes the inputs while loading, then shows the worksheet step", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock, resolvePreview } = await startPendingFilePreview(user);

    const pendingButton = within(dialog).getByRole("button", { name: "Previewing" }) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    expect(dialog.getAttribute("aria-busy")).toBe("true");
    await user.click(pendingButton);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The pending request was built from these inputs, so none of them may change under it.
    const sourceAndDestinationRadios = within(dialog).getAllByRole("radio");
    expect(sourceAndDestinationRadios.map((radio) => radio.matches(":disabled"))).toEqual([true, true, true, true]);
    await user.click(within(dialog).getByRole("radio", { name: "New Profile Deck" }));
    await user.click(within(dialog).getByRole("button", { name: "Remove file" }));
    fireEvent.drop(dialog, { dataTransfer: { files: [new File(["x"], "other.csv")] } });
    expect((within(dialog).getByRole("radio", { name: "My Vault" }) as HTMLInputElement).checked).toBe(true);
    expect((within(dialog).getByRole("radio", { name: "New Profile Deck" }) as HTMLInputElement).checked).toBe(false);
    expect(within(dialog).getByText("Selected file: book.xlsx")).toBeTruthy();
    expect(within(dialog).queryByRole("group", { name: "File upload" })).toBeNull();

    resolvePreview(
      jsonResponse(
        previewEnvelope({
          filename: "book.xlsx",
          source_format: "xlsx",
          status: "worksheet_required",
          total_rows: 0,
          worksheets: [
            { index: 0, name: "Main" },
            { index: 1, name: "Sideboard" }
          ]
        })
      )
    );

    const heading = await within(dialog).findByRole("heading", { name: "Choose a worksheet" });
    expect(document.activeElement).toBe(heading);
    expect(worksheetRadios(dialog).map((radio) => radio.labels?.[0]?.textContent)).toEqual(["Main", "Sideboard"]);
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole("radio", { name: "Main" }));
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(within(dialog).getByText("Selected file: book.xlsx")).toBeTruthy();
    expect((within(dialog).getByRole("radio", { name: "My Vault" }) as HTMLInputElement).checked).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "/api/v1/imports/preview/file?destination=profile_vault&filename=book.xlsx"
    );
    expectNoCommitRequest(fetchMock);
  });

  it("keeps keyboard focus inside the dialog while a preview is pending", async () => {
    const user = userEvent.setup();
    const { dialog } = await startPendingFilePreview(user);

    // The submit button is now disabled, so focus must not stay on it or drop to the page.
    expect(document.activeElement).toBe(dialog);
    await user.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("keeps keyboard focus inside the dialog after a pending preview fails", async () => {
    const user = userEvent.setup();
    const { dialog, resolvePreview } = await startPendingFilePreview(user);

    resolvePreview(
      jsonResponse(
        {
          error: {
            code: "import_unsupported_format",
            message: "Upload a .txt, .csv, .tsv or .xlsx file whose content matches its type."
          }
        },
        { status: 422 }
      )
    );
    await within(dialog).findByRole("alert");
    expect(previewButton(dialog).disabled).toBe(false);

    // Focus is still parked on the dialog itself, so both directions must land on its edges.
    expect(document.activeElement).toBe(dialog);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(within(dialog).getByRole("radio", { name: "My Vault" }));
    dialog.focus();
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  });

  it("stays on the source step with a neutral error when the preview fails", async () => {
    const responses = [
      jsonResponse(
        { error: { code: "import_too_large", message: "Import must be 5,242,880 bytes or smaller." } },
        { status: 413 }
      ),
      jsonResponse({})
    ];
    mockPreviewFetch(() => responses.shift() ?? jsonResponse({}));
    const user = userEvent.setup();
    const dialog = renderWizard();

    await user.type(within(dialog).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
    await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
    await user.click(previewButton(dialog));

    expect((await within(dialog).findByRole("alert")).textContent).toBe("Import must be 5,242,880 bytes or smaller.");
    expect((within(dialog).getByRole("textbox", { name: "Card list" }) as HTMLTextAreaElement).value).toBe(
      "4 Lightning Bolt"
    );

    await user.click(previewButton(dialog));
    expect((await within(dialog).findByText(/could not be loaded/)).textContent).toBe(
      "The import preview could not be loaded. Please try again."
    );
    expect(within(dialog).queryByRole("heading", { name: REVIEW_HEADING })).toBeNull();
  });

  it("shows the server's import message for a rejected file but keeps generic text for other 422s", async () => {
    const responses = [
      jsonResponse(
        {
          error: {
            code: "import_unsupported_format",
            message: "Upload a .txt, .csv, .tsv or .xlsx file whose content matches its type."
          }
        },
        { status: 422 }
      ),
      jsonResponse({ error: { code: "validation_error", message: "Field required" } }, { status: 422 })
    ];
    mockPreviewFetch(() => responses.shift() ?? jsonResponse({}));
    const user = userEvent.setup();
    const dialog = renderWizard();

    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    await user.upload(within(dialog).getByLabelText("Choose a file"), new File(["x"], "deck.csv"));
    await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
    await user.click(previewButton(dialog));

    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "Upload a .txt, .csv, .tsv or .xlsx file whose content matches its type."
    );
    expect(within(dialog).getByText("Selected file: deck.csv")).toBeTruthy();

    await user.click(previewButton(dialog));
    expect((await within(dialog).findByText(/highlighted fields/)).textContent).toBe(
      "Check the highlighted fields and try again."
    );
    expect(within(dialog).getByText("Selected file: deck.csv")).toBeTruthy();
  });

  it("scrolls a step under the header, and fills a phone's screen with the pop-up (#794)", () => {
    const dialog = renderWizard();
    const body = dialog.querySelector(".psl-import-body") as HTMLElement;

    expect(cascadedValue(body, "overflow-y")).toBe("auto");
    expect(cascadedValue(body, "min-height")).toBe("0");
    expect(cascadedValue(dialog, "max-height")).toBe("calc(100dvh - 2rem)");
    expect(cascadedValue(dialog, "height", [], PHONE_VIEWPORT)).toBe("100dvh");
    expect(cascadedValue(dialog, "max-height", [], PHONE_VIEWPORT)).toBe("none");
    expect(cascadedValue(dialog.parentElement as HTMLElement, "padding", [], PHONE_VIEWPORT)).toBe("0");
  });
});

describe("Profile import wizard worksheet step", () => {
  // Backend order, not alphabetical, with index gaps: only sheets with data are listed.
  const sheets = [
    { index: 0, name: "Sideboard" },
    { index: 2, name: "Main" },
    { index: 5, name: "Extras" }
  ];

  it("lists the worksheets in backend order and previews exactly one chosen sheet with the same file and destination", async () => {
    // A ready preview lists every worksheet, including ones without data.
    const sheetPreview = () =>
      jsonResponse(
        previewEnvelope({
          filename: "book.xlsx",
          source_format: "xlsx",
          selected_worksheet: 5,
          total_rows: 7,
          worksheets: [...sheets, { index: 1, name: "Notes" }]
        })
      );
    const user = userEvent.setup();
    const { dialog, fetchMock, file } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      sheetPreview(),
      sheetPreview(),
      worksheetRequiredResponse(sheets)
    ]);

    expect(within(dialog).getByText("Workbook: book.xlsx")).toBeTruthy();
    const radios = worksheetRadios(dialog);
    expect(radios.map((radio) => radio.labels?.[0]?.textContent)).toEqual(["Sideboard", "Main", "Extras"]);
    expect(radios.map((radio) => radio.value)).toEqual(["0", "2", "5"]);
    expect(checkedWorksheets(dialog)).toEqual([false, false, false]);
    expect(continueButton(dialog).disabled).toBe(true);

    await user.click(within(dialog).getByRole("radio", { name: "Main" }));
    await user.click(within(dialog).getByRole("radio", { name: "Extras" }));
    expect(checkedWorksheets(dialog)).toEqual([false, false, true]);
    await user.click(continueButton(dialog));

    const ready = await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(document.activeElement).toBe(ready);
    expect(summaryPairs(dialog)).toContainEqual(["Worksheet", "Extras"]);
    expect(summaryPairs(dialog)).toContainEqual(["Total rows", "7"]);
    expect(requestUrls(fetchMock)).toEqual([BOOK_URL, `${BOOK_URL}&worksheet=5`]);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(file);

    // Back from the review returns to the worksheet step with the choice kept and no new request.
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Choose a worksheet" }));
    expect(worksheetRadios(dialog).map((radio) => radio.labels?.[0]?.textContent)).toEqual(["Sideboard", "Main", "Extras"]);
    expect(checkedWorksheets(dialog)).toEqual([false, false, true]);
    expect(requestUrls(fetchMock)).toHaveLength(2);
    await user.click(continueButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(requestUrls(fetchMock)).toEqual([BOOK_URL, `${BOOK_URL}&worksheet=5`, `${BOOK_URL}&worksheet=5`]);

    // Back from the worksheet step still resets the choice, so the next source preview asks for a worksheet again.
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: "Choose a worksheet" });
    expect(requestUrls(fetchMock)).toEqual([BOOK_URL, `${BOOK_URL}&worksheet=5`, `${BOOK_URL}&worksheet=5`, BOOK_URL]);
    expect(checkedWorksheets(dialog)).toEqual([false, false, false]);
    expectNoCommitRequest(fetchMock);
  });

  it("selects and previews a worksheet with the keyboard alone", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      jsonResponse(previewEnvelope())
    ]);

    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Choose a worksheet" }));
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole("radio", { name: "Sideboard" }));
    // Arrow keys between sheets are native radio-group behavior; user-event's version needs CSS.escape, which jsdom lacks.
    await user.keyboard(" ");
    expect(checkedWorksheets(dialog)).toEqual([true, false, false]);
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Back" }));
    await user.tab();
    expect(document.activeElement).toBe(continueButton(dialog));
    await user.keyboard("{Enter}");

    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(requestUrls(fetchMock).at(-1)).toBe(`${BOOK_URL}&worksheet=0`);
  });

  it("freezes the step and blocks duplicate previews while the worksheet preview loads", async () => {
    let resolvePreview: (response: Response) => void = () => undefined;
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      new Promise<Response>((resolve) => {
        resolvePreview = resolve;
      })
    ]);

    await user.click(within(dialog).getByRole("radio", { name: "Main" }));
    await user.click(continueButton(dialog));

    const pendingButton = within(dialog).getByRole("button", { name: "Previewing" }) as HTMLButtonElement;
    expect(pendingButton.disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "Back" }) as HTMLButtonElement).disabled).toBe(true);
    expect(worksheetRadios(dialog).map((radio) => radio.matches(":disabled"))).toEqual([true, true, true]);
    expect(dialog.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(dialog);
    await user.click(pendingButton);
    await user.click(within(dialog).getByRole("radio", { name: "Extras" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(checkedWorksheets(dialog)).toEqual([false, true, false]);

    resolvePreview(jsonResponse(previewEnvelope()));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the chosen worksheet after a failed preview so a retry sends it again", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      jsonResponse(
        { error: { code: "import_workbook_limit_exceeded", message: "This workbook is too large to preview." } },
        { status: 422 }
      ),
      jsonResponse(previewEnvelope())
    ]);

    await user.click(within(dialog).getByRole("radio", { name: "Main" }));
    await user.click(continueButton(dialog));

    expect((await within(dialog).findByRole("alert")).textContent).toBe("This workbook is too large to preview.");
    expect(within(dialog).getByRole("heading", { name: "Choose a worksheet" })).toBeTruthy();
    expect(checkedWorksheets(dialog)).toEqual([false, true, false]);
    expect(continueButton(dialog).disabled).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.click(continueButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(requestUrls(fetchMock)).toEqual([BOOK_URL, `${BOOK_URL}&worksheet=2`, `${BOOK_URL}&worksheet=2`]);
  });

  it("clears the choice when the backend rejects the worksheet", async () => {
    const user = userEvent.setup();
    const { dialog } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      jsonResponse(
        { error: { code: "import_invalid_sheet", message: "Selected worksheet does not exist." } },
        { status: 422 }
      )
    ]);

    await user.click(within(dialog).getByRole("radio", { name: "Extras" }));
    await user.click(continueButton(dialog));

    expect((await within(dialog).findByRole("alert")).textContent).toBe("Selected worksheet does not exist.");
    expect(checkedWorksheets(dialog)).toEqual([false, false, false]);
    expect(continueButton(dialog).disabled).toBe(true);
  });

  it("stays on the step with a new worksheet list and keeps the choice only while it is listed", async () => {
    const user = userEvent.setup();
    const { dialog } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      worksheetRequiredResponse([
        { index: 2, name: "Main" },
        { index: 7, name: "Tokens" }
      ]),
      worksheetRequiredResponse([{ index: 7, name: "Tokens" }])
    ]);

    await user.click(within(dialog).getByRole("radio", { name: "Main" }));
    await user.click(continueButton(dialog));
    await within(dialog).findByRole("radio", { name: "Tokens" });
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Choose a worksheet" }));
    expect(checkedWorksheets(dialog)).toEqual([true, false]);

    await user.click(continueButton(dialog));
    await waitFor(() => expect(worksheetRadios(dialog)).toHaveLength(1));
    expect(checkedWorksheets(dialog)).toEqual([false]);
    expect(continueButton(dialog).disabled).toBe(true);
  });

  it("goes back to the source step with its inputs kept, the choice reset and nothing committed", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      jsonResponse(
        { error: { code: "import_workbook_limit_exceeded", message: "This workbook is too large to preview." } },
        { status: 422 }
      ),
      worksheetRequiredResponse(sheets)
    ]);

    await user.click(within(dialog).getByRole("radio", { name: "Main" }));
    await user.click(continueButton(dialog));
    await within(dialog).findByRole("alert");
    await user.click(within(dialog).getByRole("button", { name: "Back" }));

    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Choose a source and destination" }));
    expect(within(dialog).getByText("Selected file: book.xlsx")).toBeTruthy();
    expect((within(dialog).getByRole("radio", { name: "My Vault" }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).queryByRole("alert")).toBeNull();

    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: "Choose a worksheet" });
    expect(checkedWorksheets(dialog)).toEqual([false, false, false]);
    expect(requestUrls(fetchMock)).toEqual([BOOK_URL, `${BOOK_URL}&worksheet=2`, BOOK_URL]);
    expectNoCommitRequest(fetchMock);
  });

  it("keeps long workbook and worksheet names distinct and wrapping on small screens", async () => {
    const longName = "Sideboard".repeat(20);
    const user = userEvent.setup();
    const { dialog } = await openWorksheetStep(user, [
      worksheetRequiredResponse([
        { index: 0, name: `${longName} A` },
        { index: 1, name: `${longName} B` }
      ])
    ]);

    expect(worksheetRadios(dialog).map((radio) => radio.labels?.[0]?.textContent)).toEqual([`${longName} A`, `${longName} B`]);
    expect(within(dialog).getByRole("radiogroup", { name: "Worksheet" }).closest(".psl-import-worksheet-step")).toBeTruthy();
    expect(normalizedAppStyles).toMatch(/\.psl-import-worksheet-step \{\n {2}overflow-wrap: anywhere;/);
  });
});

describe("Profile import wizard review step", () => {
  it("summarizes the source and every backend count, each with a text label", async () => {
    const fetchMock = mockPreviewFetch(() =>
      jsonResponse(
        previewOf(
          { exact: 6, inferred: 5, ambiguous: 4, unresolved: 3, unsupported: 2, parse_error: 1 },
          {
            destination: "profile_deck",
            filename: "book.xlsx",
            source_format: "xlsx",
            provider_hint: "Moxfield",
            // A workbook with one data sheet is read without the worksheet step.
            selected_worksheet: 2,
            worksheets: [
              { index: 0, name: "Notes" },
              { index: 2, name: "Main" }
            ]
          }
        )
      )
    );
    const user = userEvent.setup();
    const dialog = renderWizard();
    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    await user.upload(within(dialog).getByLabelText("Choose a file"), new File(["x"], "book.xlsx"));
    await user.click(within(dialog).getByRole("radio", { name: "New Profile Deck" }));
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });

    expect(summaryPairs(dialog)).toEqual([
      ["Source", "book.xlsx"],
      ["Format", "XLSX"],
      ["Worksheet", "Main"],
      ["Destination", "New Profile Deck"],
      ["Total rows", "21"],
      ["✓ Exact", "6"],
      ["~ Inferred", "5"],
      ["⚠ Needs review", "4"],
      ["✕ Not found", "3"],
      ["✕ Unreadable", "1"]
    ]);
    // The symbols are decoration; the text label carries the meaning.
    expect(Array.from(dialog.querySelectorAll("dt [aria-hidden='true']"), (node) => node.textContent)).toEqual([
      "✓",
      "~",
      "⚠",
      "✕",
      "✕"
    ]);

    // Without the worksheet step, Back returns to the source step with its inputs kept.
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect(within(dialog).getByText("Selected file: book.xlsx")).toBeTruthy();
    expect((within(dialog).getByRole("radio", { name: "New Profile Deck" }) as HTMLInputElement).checked).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("names pasted text as the source and leaves out an unset provider and worksheet", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, MIXED_PREVIEW);

    expect(summaryPairs(dialog).slice(0, 4)).toEqual([
      ["Source", "Pasted text"],
      ["Format", "Pasted text"],
      ["Destination", "My Vault"],
      ["Total rows", "6"]
    ]);
  });

  it("lists every status with its line, quantity, card, section and printing or details, and commits nothing", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_PREVIEW);

    const table = previewTable(dialog);
    expect(within(table).getAllByRole("columnheader").map((header) => [header.textContent, header.getAttribute("scope")])).toEqual([
      ["Line", "col"],
      ["Qty", "col"],
      ["Card", "col"],
      ["Section", "col"],
      ["Status", "col"],
      ["Printing or details", "col"],
      ["Include", "col"]
    ]);
    const cells = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell").map(visibleText));
    expect(cells).toEqual([
      ["1", "4", "Lightning Bolt", "mainboard", "✓ Exact", "Magic 2010 (M10) #146", ""],
      ["2", "2", "Counterspell", "", "~ Inferred", "Suggested by PSL", ""],
      ["3", "1", "Forest", "mainboard", "⚠ Needs review", "12 printings match", ""],
      ["4", "1", "1 ??? (ZZZ) 999", "", "✕ Not found", "No card matches this row.", ""],
      ["5", "1", "Sol Ring", "maybeboard", "⊘ Unsupported section", "Maybeboard cards are not imported.", "Excluded"],
      ["6", "", "", "", "✕ Unreadable", "Line 6 has no valid quantity.", ""]
    ]);

    // Each status has its own class, and an unsupported section is colored apart from a card that was not found.
    const statuses = Array.from(table.querySelectorAll(".psl-import-status"));
    expect(new Set(statuses.map((node) => node.className)).size).toBe(6);
    expect(cascadedValue(statuses[4] as Element, "color")).not.toBe(cascadedValue(statuses[3] as Element, "color"));
    // The table scrolls sideways inside the mockup's 1100px dialog instead of squeezing seven columns (#794).
    expect(table.parentElement?.classList.contains("table-container")).toBe(true);
    expect(cascadedValue(dialog, "width")).toBe("min(68.75rem, 100%)");

    // Rows hold only their printing selectors and include checkboxes.
    expect(within(table).queryAllByRole("button")).toEqual([]);
    expect(within(table).queryAllByRole("radio")).toEqual([]);

    // Rows still block the import, so the review offers no way forward and no generic Import button.
    expect(continueButton(dialog).disabled).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Import" })).toBeNull();
    expect(within(dialog).queryByText("Importing comes in a later step.")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("filters rows by each status locally, one at a time, without another request", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_PREVIEW);

    expect(filterButtons(dialog).map((button) => [spokenText(button), button.getAttribute("aria-pressed")])).toEqual([
      ["All (6)", "true"],
      ["Exact (1)", "false"],
      ["Inferred (1)", "false"],
      ["Needs review (1)", "false"],
      ["Not found (1)", "false"],
      ["Excluded (1)", "false"],
      ["Unreadable (1)", "false"]
    ]);
    expect(lineNumbers(dialog)).toEqual(["1", "2", "3", "4", "5", "6"]);

    const views: [string, string[]][] = [
      ["Exact (1)", ["1"]],
      ["Inferred (1)", ["2"]],
      ["Needs review (1)", ["3"]],
      ["Not found (1)", ["4"]],
      ["Excluded (1)", ["5"]],
      ["Unreadable (1)", ["6"]],
      ["All (6)", ["1", "2", "3", "4", "5", "6"]]
    ];
    for (const [name, lines] of views) {
      await user.click(filterButton(dialog, name));
      expect(pressedFilters(dialog)).toEqual([name]);
      expect(lineNumbers(dialog)).toEqual(lines);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("keeps rows that share a line number apart when the filter changes", async () => {
    // Nothing promises one preview row per source line, so rows must not be keyed by it.
    const consoleError = vi.spyOn(console, "error");
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(
      user,
      previewEnvelope({
        total_rows: 4,
        counts: { ...NO_COUNTS, exact: 2, inferred: 1, unresolved: 1 },
        rows: [
          previewRow(1, "exact"),
          previewRow(2, "exact", { card_name: "Island" }),
          previewRow(2, "unresolved", { card_name: "Isle of Nowhere" }),
          previewRow(3, "inferred")
        ]
      })
    );
    const cardNames = () => Array.from(previewTable(dialog).tBodies[0]?.rows ?? [], (row) => row.cells[2]?.textContent);

    expect(lineNumbers(dialog)).toEqual(["1", "2", "2", "3"]);
    expect(cardNames()).toEqual(["Card 1", "Island", "Isle of Nowhere", "Card 3"]);
    await user.click(filterButton(dialog, "Not found (1)"));
    expect(cardNames()).toEqual(["Isle of Nowhere"]);
    await user.click(filterButton(dialog, "Exact (2)"));
    expect(cardNames()).toEqual(["Card 1", "Island"]);
    await user.click(filterButton(dialog, "All (4)"));
    expect(cardNames()).toEqual(["Card 1", "Island", "Isle of Nowhere", "Card 3"]);
    expect(consoleError.mock.calls.filter((call) => String(call[0]).includes("same key"))).toEqual([]);
    consoleError.mockRestore();
  });

  it("pages the filtered rows 100 at a time and starts each new filter on its first page", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, previewOf({ exact: 150, inferred: 100 }));
    const previous = () => within(dialog).getByRole("button", { name: "Previous" });
    const next = () => within(dialog).getByRole("button", { name: "Next" });

    expect(rangeText(dialog)).toBe("Showing 1–100 of 250");
    expect(lineNumbers(dialog)).toHaveLength(100);
    expect(previous().getAttribute("aria-disabled")).toBe("true");

    await user.click(next());
    await user.click(next());
    expect(rangeText(dialog)).toBe("Showing 201–250 of 250");
    expect(lineNumbers(dialog)).toEqual(Array.from({ length: 50 }, (_, index) => String(201 + index)));
    // At the last page Next stays focusable, so keyboard focus never drops out of the dialog.
    expect(next().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(next());
    await user.click(next());
    expect(rangeText(dialog)).toBe("Showing 201–250 of 250");
    await user.click(previous());
    expect(rangeText(dialog)).toBe("Showing 101–200 of 250");

    await user.click(filterButton(dialog, "Inferred (100)"));
    expect(rangeText(dialog)).toBe("Showing 1–100 of 100");
    expect(lineNumbers(dialog)[0]).toBe("151");
    expect(within(dialog).queryByRole("button", { name: "Next" })).toBeNull();

    await user.click(filterButton(dialog, "Exact (150)"));
    expect(rangeText(dialog)).toBe("Showing 1–100 of 150");
    await user.click(next());
    expect(rangeText(dialog)).toBe("Showing 101–150 of 150");
    expect(lineNumbers(dialog).at(-1)).toBe("150");
    await user.click(filterButton(dialog, "All (250)"));
    expect(rangeText(dialog)).toBe("Showing 1–100 of 250");
    expect(lineNumbers(dialog)[0]).toBe("1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a 10,000-row preview usable by rendering one page at a time", async () => {
    switchLocale("en-US");
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(
      user,
      previewOf({ exact: 9000, ambiguous: 500, unresolved: 300, parse_error: 200 })
    );

    // Counts group thousands in the viewer's locale (#686).
    expect(summaryPairs(dialog)).toContainEqual(["Total rows", "10,000"]);
    expect(summaryPairs(dialog)).toContainEqual(["✓ Exact", "9,000"]);
    expect(filterButton(dialog, "All (10,000)")).toBeTruthy();
    expect(readinessText(dialog)).toBe("Not ready: 10,000 rows to resolve. Choose a printing or exclude each one.");
    expect(lineNumbers(dialog)).toHaveLength(100);
    expect(rangeText(dialog)).toBe("Showing 1–100 of 10,000");
    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(lineNumbers(dialog)[0]).toBe("101");

    await user.click(filterButton(dialog, "Unreadable (200)"));
    expect(rangeText(dialog)).toBe("Showing 1–100 of 200");
    expect(lineNumbers(dialog)[0]).toBe("9801");

    await user.click(filterButton(dialog, "Excluded (0)"));
    expect(within(dialog).queryByRole("table")).toBeNull();
    expect(within(dialog).getByText("No rows match this filter.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });
});

describe("Profile import wizard row reconciliation", () => {
  it("starts every status in its own state and offers a printing choice only for ambiguous and inferred rows", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_PREVIEW);
    const table = previewTable(dialog);

    // Exact, unresolved, parse-error and unsupported rows get no selector, so no printing can be invented.
    expect(within(table).getAllByRole("combobox").map((select) => select.getAttribute("aria-label"))).toEqual([
      "Printing for Counterspell, line 2",
      "Printing for Forest, line 3"
    ]);
    const forest = printingSelect(dialog, "Forest, line 3");
    expect(within(forest).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Choose a printing",
      ALPHA_FOREST,
      BETA_FOREST
    ]);
    expect(forest.value).toBe("");
    const counterspell = printingSelect(dialog, "Counterspell, line 2");
    expect(within(counterspell).getAllByRole("option").map((option) => option.textContent)).toEqual([
      ALPHA_COUNTERSPELL,
      BETA_COUNTERSPELL
    ]);
    expect(selectedPrinting(counterspell)).toBe(ALPHA_COUNTERSPELL);
    expect(within(tableRowOf(counterspell)).getByText("Suggested by PSL")).toBeTruthy();

    const boxes = within(table).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((box) => [box.getAttribute("aria-label"), box.checked, box.disabled])).toEqual([
      ["Include Lightning Bolt, line 1", true, false],
      ["Include Counterspell, line 2", true, false],
      ["Include Forest, line 3", true, false],
      ["Include 1 ??? (ZZZ) 999, line 4", true, false],
      ["Include Sol Ring, line 5", false, true],
      ["Include line 6", true, false]
    ]);
    // The unsupported row says it is excluded in text, beside the reason, not only by its muted style.
    const solRing = tableRowOf(includeBox(dialog, "Sol Ring, line 5"));
    expect(solRing.classList.contains("psl-import-row-excluded")).toBe(true);
    expect(within(solRing).getByText("Excluded")).toBeTruthy();
    expect(within(solRing).getByText("Maybeboard cards are not imported.")).toBeTruthy();
    expect(within(table).getAllByText("Excluded")).toHaveLength(1);
    expect(normalizedAppStyles).toMatch(/\.psl-import-row-excluded td \{\n {2}color: var\(--psl-text-muted\);/);

    // The Vault takes no suggested printing on trust, so the inferred row also waits for a choice.
    expect(readinessText(dialog)).toBe("Not ready: 4 rows to resolve. Choose a printing or exclude each one.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("chooses a backend candidate for an ambiguous row with the keyboard and names the choice in text", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_PREVIEW);
    const forest = printingSelect(dialog, "Forest, line 3");

    for (let presses = 0; presses < 30 && document.activeElement !== forest; presses += 1) {
      await user.tab();
    }
    expect(document.activeElement).toBe(forest);
    // Arrow keys inside a native select are browser behavior that jsdom lacks, so pick the option directly.
    await user.selectOptions(forest, BETA_FOREST);
    expect(selectedPrinting(forest)).toBe(BETA_FOREST);
    const row = tableRowOf(forest);
    expect(within(row).getByText("Chosen by you")).toBeTruthy();
    expect(within(row).getByText("Needs review", { exact: false })).toBeTruthy();

    await user.tab();
    expect(document.activeElement).toBe(includeBox(dialog, "Forest, line 3"));
    await user.keyboard(" ");
    expect(includeBox(dialog, "Forest, line 3").checked).toBe(false);
    await user.keyboard(" ");
    expect(includeBox(dialog, "Forest, line 3").checked).toBe(true);
    expect(selectedPrinting(forest)).toBe(BETA_FOREST);

    // Clearing the choice puts the row back to needing one.
    await user.selectOptions(forest, "Choose a printing");
    expect(forest.value).toBe("");
    expect(within(row).queryByText("Chosen by you")).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("overrides an inferred deck printing with another candidate and keeps the row labelled inferred", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_DECK_PREVIEW);
    const counterspell = printingSelect(dialog, "Counterspell, line 2");
    const row = tableRowOf(counterspell);

    await user.selectOptions(counterspell, BETA_COUNTERSPELL);
    expect(selectedPrinting(counterspell)).toBe(BETA_COUNTERSPELL);
    expect(within(row).getByText("Changed by you")).toBeTruthy();
    expect(within(row).queryByText("Suggested by PSL")).toBeNull();
    expect(within(row).getByText("Inferred", { exact: false })).toBeTruthy();

    await user.selectOptions(counterspell, ALPHA_COUNTERSPELL);
    expect(within(row).getByText("Suggested by PSL")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("excludes and restores a row, keeping its earlier choice and everything else about it", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_PREVIEW);
    const forest = printingSelect(dialog, "Forest, line 3");
    const forestRow = tableRowOf(forest);

    await user.selectOptions(forest, ALPHA_FOREST);
    await user.click(includeBox(dialog, "Forest, line 3"));
    expect(forestRow.classList.contains("psl-import-row-excluded")).toBe(true);
    expect(within(forestRow).getByText("Excluded")).toBeTruthy();
    // The 24px box sits in a 36px label, and a click on the label toggles it too (#684).
    const forestBox = includeBox(dialog, "Forest, line 3");
    expect(forestBox.parentElement?.className).toBe("psl-row-checkbox");
    await user.click(forestBox.parentElement as HTMLElement);
    expect(forestBox.checked).toBe(true);
    expect(forestRow.classList.contains("psl-import-row-excluded")).toBe(false);
    expect(within(forestRow).queryByText("Excluded")).toBeNull();
    expect(selectedPrinting(forest)).toBe(ALPHA_FOREST);
    expect(within(forestRow).getByText("Chosen by you")).toBeTruthy();

    // An exact row has nothing to choose, and excluding and restoring it changes nothing else.
    const boltRow = tableRowOf(includeBox(dialog, "Lightning Bolt, line 1"));
    const boltCells = () => within(boltRow).getAllByRole("cell").map(visibleText);
    const before = boltCells();
    await user.click(includeBox(dialog, "Lightning Bolt, line 1"));
    expect(boltCells()).toEqual([...before.slice(0, -1), "Excluded"]);
    await user.click(includeBox(dialog, "Lightning Bolt, line 1"));
    expect(boltCells()).toEqual(before);

    // Unresolved and parse-error rows can only be excluded.
    await user.click(includeBox(dialog, "1 ??? (ZZZ) 999, line 4"));
    await user.click(includeBox(dialog, "line 6"));
    expect(includedStates(dialog)).toEqual([true, true, true, false, false, false]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("imports resolved rows only by excluding every blocking row, says how many, and lets each come back", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_DECK_PREVIEW);

    // A deck imports the suggested printing, so only the ambiguous, unresolved and parse-error rows block.
    expect(readinessText(dialog)).toBe("Not ready: 3 rows to resolve. Choose a printing or exclude each one.");
    await user.click(within(dialog).getByRole("button", { name: "Import resolved rows only" }));
    expect(
      within(dialog).getByText("Excluded 3 rows that could not be imported yet. Use the Include checkbox to restore a row.")
    ).toBeTruthy();
    expect(includedStates(dialog)).toEqual([true, true, false, false, false, false]);
    expect(readinessText(dialog)).toBe("Ready: 2 rows to import.");
    // Nothing is dropped silently: every row is still listed.
    expect(lineNumbers(dialog)).toEqual(["1", "2", "3", "4", "5", "6"]);

    await user.click(includeBox(dialog, "1 ??? (ZZZ) 999, line 4"));
    expect(readinessText(dialog)).toBe("Not ready: 1 row to resolve. Choose a printing or exclude each one.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("needs a printing for every included Vault row and at least one included row", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, MIXED_PREVIEW);

    await user.click(includeBox(dialog, "1 ??? (ZZZ) 999, line 4"));
    await user.click(includeBox(dialog, "line 6"));
    await user.selectOptions(printingSelect(dialog, "Forest, line 3"), BETA_FOREST);
    expect(readinessText(dialog)).toBe("Not ready: 1 row to resolve. Choose a printing or exclude each one.");
    await user.selectOptions(printingSelect(dialog, "Counterspell, line 2"), BETA_COUNTERSPELL);
    expect(readinessText(dialog)).toBe("Ready: 3 rows to import.");

    for (const label of ["Lightning Bolt, line 1", "Counterspell, line 2", "Forest, line 3"]) {
      await user.click(includeBox(dialog, label));
    }
    expect(readinessText(dialog)).toBe("Not ready: include at least one row.");
  });

  it("lists excluded rows under Excluded with a live count and keeps every row's state across filters", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_PREVIEW);

    await user.selectOptions(printingSelect(dialog, "Forest, line 3"), BETA_FOREST);
    await user.click(includeBox(dialog, "Lightning Bolt, line 1"));
    await user.click(filterButton(dialog, "Excluded (2)"));
    expect(lineNumbers(dialog)).toEqual(["1", "5"]);

    await user.click(filterButton(dialog, "Needs review (1)"));
    expect(selectedPrinting(printingSelect(dialog, "Forest, line 3"))).toBe(BETA_FOREST);

    // Restoring a row drops it from this filter, so focus moves to the filter instead of out of the dialog.
    await user.click(filterButton(dialog, "Excluded (2)"));
    await user.click(includeBox(dialog, "Lightning Bolt, line 1"));
    expect(lineNumbers(dialog)).toEqual(["5"]);
    expect(document.activeElement).toBe(filterButton(dialog, "Excluded (1)"));
    await user.click(filterButton(dialog, "All (6)"));
    expect(includedStates(dialog)).toEqual([true, true, true, true, false, true]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("keeps each row's choice, Include state and note apart when two rows share a source line", async () => {
    // Row state is kept by position, so two rows from one source line never share a choice or an exclusion.
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(
      user,
      previewEnvelope({
        total_rows: 2,
        counts: { ...NO_COUNTS, ambiguous: 2 },
        rows: [
          { ...MIXED_ROWS[2], quantity: 2 },
          previewRow(3, "ambiguous", {
            quantity: 3,
            card_name: "Island",
            section: "sideboard",
            candidate_count: 2,
            candidate_set: 2
          })
        ],
        candidate_sets: [
          ...MIXED_CANDIDATE_SETS,
          [printing("Limited Edition Alpha", "lea", "288"), printing("Limited Edition Beta", "leb", "289")]
        ]
      })
    );
    const cells = (label: string) => within(tableRowOf(includeBox(dialog, label))).getAllByRole("cell").map(visibleText);
    const forestCells = ["3", "2", "Forest", "mainboard", "⚠ Needs review", "Chosen by you", ""];
    const islandCells = ["3", "3", "Island", "sideboard", "⚠ Needs review", "2 printings match"];

    await user.selectOptions(printingSelect(dialog, "Forest, line 3"), BETA_FOREST);
    await user.click(includeBox(dialog, "Island, line 3"));
    expect(cells("Forest, line 3")).toEqual(forestCells);
    expect(cells("Island, line 3")).toEqual([...islandCells, "Excluded"]);
    expect(printingSelect(dialog, "Island, line 3").value).toBe("");
    expect(includedStates(dialog)).toEqual([true, false]);

    await user.click(filterButton(dialog, "Excluded (1)"));
    expect(within(dialog).queryByRole("checkbox", { name: "Include Forest, line 3" })).toBeNull();
    expect(cells("Island, line 3")).toEqual([...islandCells, "Excluded"]);
    await user.click(includeBox(dialog, "Island, line 3"));
    expect(within(dialog).getByText("No rows match this filter.")).toBeTruthy();

    await user.click(filterButton(dialog, "All (2)"));
    expect(cells("Forest, line 3")).toEqual(forestCells);
    expect(selectedPrinting(printingSelect(dialog, "Forest, line 3"))).toBe(BETA_FOREST);
    expect(cells("Island, line 3")).toEqual([...islandCells, ""]);
    expect(printingSelect(dialog, "Island, line 3").value).toBe("");
    expect(includedStates(dialog)).toEqual([true, true]);
    expect(readinessText(dialog)).toBe("Not ready: 1 row to resolve. Choose a printing or exclude each one.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("falls back to the first Excluded page and keeps focus on the filter when a later page's only row is restored", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, previewOf({ unresolved: 101 }));

    await user.click(within(dialog).getByRole("button", { name: "Import resolved rows only" }));
    await user.click(filterButton(dialog, "Excluded (101)"));
    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(rangeText(dialog)).toBe("Showing 101–101 of 101");
    expect(lineNumbers(dialog)).toEqual(["101"]);

    // Restoring the row empties page two, so the view clamps to page one and focus moves to the filter.
    await user.click(includeBox(dialog, "Card 101, line 101"));
    expect(rangeText(dialog)).toBe("Showing 1–100 of 100");
    expect(lineNumbers(dialog)).toEqual(Array.from({ length: 100 }, (_, index) => String(index + 1)));
    expect(within(dialog).queryByRole("button", { name: "Next" })).toBeNull();
    expect(document.activeElement).toBe(filterButton(dialog, "Excluded (100)"));

    await user.click(filterButton(dialog, "All (101)"));
    await user.click(within(dialog).getByRole("button", { name: "Next" }));
    expect(lineNumbers(dialog)).toEqual(["101"]);
    expect(includeBox(dialog, "Card 101, line 101").checked).toBe(true);
    expect(readinessText(dialog)).toBe("Not ready: 1 row to resolve. Choose a printing or exclude each one.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("starts every new preview from the backend's states", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, MIXED_PREVIEW);

    await user.click(includeBox(dialog, "Lightning Bolt, line 1"));
    await user.selectOptions(printingSelect(dialog, "Forest, line 3"), BETA_FOREST);
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });

    expect(includedStates(dialog)).toEqual([true, true, true, true, false, true]);
    expect(printingSelect(dialog, "Forest, line 3").value).toBe("");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expectNoCommitRequest(fetchMock);
  });
});

const BOLT = printing("Magic 2010", "m10", "146");
// Two exact Vault rows and one that blocks until it is excluded.
const VAULT_READY_PREVIEW = previewEnvelope({
  filename: "cards.csv",
  source_format: "csv",
  total_rows: 3,
  counts: { ...NO_COUNTS, exact: 2, unresolved: 1 },
  rows: [
    previewRow(1, "exact", { quantity: 4, card_name: "Lightning Bolt", printing: BOLT }),
    previewRow(2, "exact", { quantity: 3, card_name: "Forest", printing: printing("Limited Edition Alpha", "lea", "294") }),
    previewRow(3, "unresolved", {
      card_name: null,
      source_text: "1 ??? (ZZZ) 999",
      issue: { code: "card_not_found", message: "No card matches this row." }
    })
  ]
});
const VAULT_COMMIT_BODY = JSON.stringify({
  rows: [
    { card_printing_id: "printing-m10-146", line_number: 1, quantity: 4, finish_hint: null },
    { card_printing_id: "printing-lea-294", line_number: 2, quantity: 3, finish_hint: null }
  ]
});
// Exact rows in the mainboard, the commander zone and the sideboard, which a Profile Deck does not take.
const DECK_READY_PREVIEW = previewEnvelope({
  destination: "profile_deck",
  total_rows: 3,
  counts: { ...NO_COUNTS, exact: 3 },
  rows: [
    previewRow(1, "exact", { quantity: 4, card_name: "Lightning Bolt", section: "mainboard", printing: BOLT }),
    previewRow(2, "exact", { quantity: 1, card_name: "Sol Ring", section: "commander", printing: printing("Commander", "cmd", "261") }),
    previewRow(3, "exact", { quantity: 2, card_name: "Pyroblast", section: "sideboard", printing: printing("Ice Age", "ice", "213") })
  ]
});
const VAULT_CONFIRM_HEADING = "Add these quantities to My Vault";
const DECK_CONFIRM_HEADING = "Create a Profile Deck";
const NOTHING_CHANGED = "Import could not be completed. No changes were made.";
const OUTCOME_UNKNOWN =
  "We couldn't confirm whether the import finished. Reload the page to see your current Vault and decks before importing again.";

function namedButton(dialog: HTMLElement, name: string): HTMLButtonElement {
  return within(dialog).getByRole("button", { name }) as HTMLButtonElement;
}

function commitCalls(fetchMock: FetchMock) {
  return fetchMock.mock.calls.filter(([input]) => String(input).includes("/imports/commit"));
}

// The success message's text; the window's result step says the same sentence (#794).
async function findSuccessToast(text: string): Promise<HTMLElement> {
  return waitFor(() => {
    const toast = document.querySelector<HTMLElement>(".psl-toast-notification-success");
    expect(toast?.textContent).toContain(text);
    return toast as HTMLElement;
  });
}

function alertParagraphs(alert: HTMLElement): (string | null)[] {
  return Array.from(alert.querySelectorAll("p"), (paragraph) => paragraph.textContent);
}

async function continueToConfirmation(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, heading: string) {
  await user.click(continueButton(dialog));
  return within(dialog).getByRole("heading", { name: heading });
}

// Opens the Vault confirmation step with the blocking row excluded.
async function openVaultConfirmation(
  user: ReturnType<typeof userEvent.setup>,
  options: WizardProps & { commits?: CommitResponse[] } = {}
) {
  const opened = await openReviewStep(user, VAULT_READY_PREVIEW, options);
  await user.click(namedButton(opened.dialog, "Import resolved rows only"));
  await continueToConfirmation(user, opened.dialog, VAULT_CONFIRM_HEADING);
  return opened;
}

// Opens the deck confirmation step with a deck name typed in.
async function openDeckConfirmation(
  user: ReturnType<typeof userEvent.setup>,
  options: WizardProps & { commits?: CommitResponse[] } = {}
) {
  const opened = await openReviewStep(user, DECK_READY_PREVIEW, options);
  await continueToConfirmation(user, opened.dialog, DECK_CONFIRM_HEADING);
  await user.type(within(opened.dialog).getByRole("textbox", { name: "Deck name" }), "Burn");
  return opened;
}

// A response the API client cannot read: JSON by its header, not by its body.
function unreadableJson(status: number): CommitResponse {
  return () => new Response("{not json", { headers: { "Content-Type": "application/json" }, status });
}

describe("Profile import wizard confirmation step", () => {
  it("groups thousands in the confirmation summary of a large import (#686)", async () => {
    switchLocale("de-DE");
    const user = userEvent.setup();
    const unresolved = { card_name: null, issue: { code: "card_not_found", message: "No card matches this row." } };
    const rows = [
      ...Array.from({ length: 1000 }, (_, index) => previewRow(index + 1, "exact", { printing: BOLT })),
      ...Array.from({ length: 1000 }, (_, index) => previewRow(index + 1001, "unresolved", unresolved))
    ];
    const { dialog } = await openReviewStep(
      user,
      previewEnvelope({ total_rows: 2000, counts: { ...NO_COUNTS, exact: 1000, unresolved: 1000 }, rows })
    );
    await user.click(namedButton(dialog, "Import resolved rows only"));
    await continueToConfirmation(user, dialog, VAULT_CONFIRM_HEADING);

    expect(summaryPairs(dialog).slice(2)).toEqual([
      ["Rows to import", "1.000"],
      ["Total quantity", "1.000"],
      ["Rows not imported", "1.000"],
      ["Unresolved", "1.000"],
      ["Unsupported", "0"]
    ]);
    expect(within(dialog).getByText("1.000 rows will not be imported.")).toBeTruthy();
  });

  it("opens only from a ready review and summarizes an additive Vault import before anything is sent", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, VAULT_READY_PREVIEW);

    // The unresolved row blocks the import, so the review offers no way forward yet.
    expect(continueButton(dialog).disabled).toBe(true);
    await user.click(namedButton(dialog, "Import resolved rows only"));
    expect(continueButton(dialog).disabled).toBe(false);
    const heading = await continueToConfirmation(user, dialog, VAULT_CONFIRM_HEADING);

    expect(document.activeElement).toBe(heading);
    expect(summaryPairs(dialog)).toEqual([
      ["Destination", "My Vault"],
      ["Source", "cards.csv"],
      ["Rows to import", "2"],
      ["Total quantity", "7"],
      ["Rows not imported", "1"],
      ["Unresolved", "1"],
      ["Unsupported", "0"]
    ]);
    expect(within(dialog).getByText("1 row will not be imported.")).toBeTruthy();
    expect(within(dialog).getByText("These quantities are added to the cards already in My Vault.")).toBeTruthy();
    // Additive only: nothing reads as a replacement, a sync or a league pool change.
    expect(dialog.textContent).not.toMatch(/replac|sync|season|league|pool/i);
    expect(within(dialog).queryByRole("button", { name: "Import" })).toBeNull();
    expect(namedButton(dialog, "Add to My Vault").disabled).toBe(false);

    // Back returns to the review with every row state kept.
    await user.click(namedButton(dialog, "Back"));
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: REVIEW_HEADING }));
    expect(includedStates(dialog)).toEqual([true, true, false]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expectNoCommitRequest(fetchMock);
  });

  it("sends one Vault commit while pending, freezes the step, then shows the result and hands the page the new Vault", async () => {
    let resolveCommit: (response: Response) => void = () => undefined;
    const onClose = vi.fn();
    const onVaultImported = vi.fn();
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openVaultConfirmation(user, {
      commits: [
        () =>
          new Promise<Response>((resolve) => {
            resolveCommit = resolve;
          })
      ],
      onClose,
      onVaultImported
    });

    // The confirm step's buttons are its mockup's: a gold action and a plain Cancel (#794).
    expect(namedButton(dialog, "Add to My Vault").className).toBe("button is-primary");
    expect(namedButton(dialog, "Cancel").className).toBe("button is-ghost");
    await user.click(namedButton(dialog, "Add to My Vault"));
    const pendingButton = namedButton(dialog, "Importing…");
    expect(pendingButton.disabled).toBe(true);
    expect(namedButton(dialog, "Back").disabled).toBe(true);
    expect(namedButton(dialog, "Cancel").disabled).toBe(true);
    expect(namedButton(dialog, "Close import").disabled).toBe(true);
    expect(document.activeElement).toBe(dialog);
    // Another press or Escape while pending sends nothing more and keeps the dialog open.
    await user.click(pendingButton);
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    expect(commitCalls(fetchMock)).toHaveLength(1);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/imports/commit/profile-vault",
      expect.objectContaining({ body: VAULT_COMMIT_BODY, method: "POST" })
    );

    resolveCommit(jsonResponse(profileVaultEnvelope()));
    const resultHeading = await within(dialog).findByRole("heading", { name: "Added to My Vault" });
    expect(document.activeElement).toBe(resultHeading);
    // The result is a success message, as for every other change (#361).
    await findSuccessToast("Added 2 rows, 7 cards in total, to My Vault.");
    expect(within(dialog).queryByRole("status")).toBeNull();
    expect(onVaultImported).toHaveBeenCalledTimes(1);
    expect(onVaultImported.mock.calls[0]?.[0]).toEqual(expect.objectContaining({ items: [expect.anything()] }));
    expect(namedButton(dialog, "Close")).toBeTruthy();
    await user.click(namedButton(dialog, "Open Vault"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(commitCalls(fetchMock)).toHaveLength(1);
  });

  it("keeps a Vault import disabled while the Vault has unsaved changes", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openVaultConfirmation(user, { vaultIsDirty: true });

    expect(within(dialog).getByText("Save your Vault changes before importing into My Vault.")).toBeTruthy();
    expect(namedButton(dialog, "Add to My Vault").disabled).toBe(true);
    await user.click(namedButton(dialog, "Add to My Vault"));
    expectNoCommitRequest(fetchMock);
  });

  it("collects a deck name and size, shows the excluded sideboard, and creates the deck from mainboard and commander rows", async () => {
    const onDeckImported = vi.fn();
    const onOpenDeck = vi.fn();
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, DECK_READY_PREVIEW, {
      commits: [
        () =>
          jsonResponse(profileDeckEnvelope({ cardCount: 5, deckId: "deck-9", minimumLegalCardCount: 60, name: "Burn" }), {
            status: 201
          })
      ],
      onDeckImported,
      onOpenDeck,
      // Unsaved Vault edits never hold up a deck import.
      vaultIsDirty: true
    });

    // The sideboard row starts excluded and locked, with its reason in the row.
    const sideboardBox = includeBox(dialog, "Pyroblast, line 3");
    expect(sideboardBox.checked).toBe(false);
    expect(sideboardBox.disabled).toBe(true);
    expect(within(tableRowOf(sideboardBox)).getByText("Rows in the sideboard section aren't added to a Profile Deck.")).toBeTruthy();
    expect(filterButton(dialog, "Excluded (1)")).toBeTruthy();
    expect(readinessText(dialog)).toBe("Ready: 2 rows to import.");

    await continueToConfirmation(user, dialog, DECK_CONFIRM_HEADING);
    expect(summaryPairs(dialog)).toEqual([
      ["Destination", "New Profile Deck"],
      ["Source", "Pasted text"],
      ["Rows to import", "2"],
      ["Total quantity", "5"],
      ["Rows not imported", "1"],
      ["Unresolved", "0"],
      ["Unsupported", "1"]
    ]);
    expect(within(dialog).getByText("1 row will not be imported.")).toBeTruthy();
    expect(within(dialog).getByText("Not imported by section: sideboard (1 row).")).toBeTruthy();
    expect(within(dialog).queryByText(/Save your Vault changes/)).toBeNull();

    const nameInput = within(dialog).getByRole("textbox", { name: "Deck name" }) as HTMLInputElement;
    const sizeSelect = within(dialog).getByRole("combobox", { name: "Deck size" }) as HTMLSelectElement;
    const createButton = namedButton(dialog, "Create Profile Deck");
    expect(nameInput.maxLength).toBe(120);
    expect(nameInput.required).toBe(true);
    expect(Array.from(sizeSelect.options, (option) => option.value)).toEqual(["40", "60", "100"]);
    expect(sizeSelect.value).toBe("40");
    expect(createButton.disabled).toBe(true);
    await user.type(nameInput, "   ");
    expect(createButton.disabled).toBe(true);
    await user.clear(nameInput);
    await user.type(nameInput, "  Burn  ");
    await user.selectOptions(sizeSelect, "60");
    expect(createButton.className).toBe("button is-primary");
    await user.click(createButton);

    const resultHeading = await within(dialog).findByRole("heading", { name: "Profile Deck created" });
    expect(document.activeElement).toBe(resultHeading);
    await findSuccessToast("Created Burn with 5 cards.");
    expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/v1/imports/commit/profile-deck",
      expect.objectContaining({
        body: JSON.stringify({
          minimum_legal_card_count: 60,
          name: "Burn",
          rows: [
            { card_printing_id: "printing-m10-146", line_number: 1, quantity: 4, section: "mainboard" },
            { card_printing_id: "printing-cmd-261", line_number: 2, quantity: 1, section: "commander" }
          ]
        }),
        method: "POST"
      })
    );
    expect(onDeckImported).toHaveBeenCalledWith(expect.objectContaining({ id: "deck-9", name: "Burn" }));
    await user.click(namedButton(dialog, "Open Deck"));
    expect(onOpenDeck).toHaveBeenCalledWith("deck-9");
  });

  it("keeps the confirmation and its rows after a rejected commit, says nothing changed, names the lines, and retries", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openVaultConfirmation(user, {
      commits: [
        () =>
          jsonResponse(
            {
              error: {
                code: "import_printing_not_found",
                message: "A printing in this import is no longer available. No changes were made.",
                details: { line_numbers: [2] }
              }
            },
            { status: 422 }
          ),
        () => jsonResponse(profileVaultEnvelope())
      ]
    });

    await user.click(namedButton(dialog, "Add to My Vault"));
    const alert = await within(dialog).findByRole("alert");
    expect(document.activeElement).toBe(alert);
    expect(alertParagraphs(alert)).toEqual([
      NOTHING_CHANGED,
      "A printing in this import is no longer available.",
      "Affected lines: 2."
    ]);
    expect(within(dialog).getByRole("heading", { name: VAULT_CONFIRM_HEADING })).toBeTruthy();

    // Back keeps the reconciliation, and the retry sends the same rows again.
    await user.click(namedButton(dialog, "Back"));
    expect(includedStates(dialog)).toEqual([true, true, false]);
    await continueToConfirmation(user, dialog, VAULT_CONFIRM_HEADING);
    await user.click(namedButton(dialog, "Add to My Vault"));
    expect(await within(dialog).findByRole("heading", { name: "Added to My Vault" })).toBeTruthy();
    const commits = commitCalls(fetchMock);
    expect(commits).toHaveLength(2);
    expect(commits[1]?.[1]?.body).toBe(VAULT_COMMIT_BODY);
  });

  it("shows a deck name error from the server, lets the user rename and retry, and keeps other messages generic", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openReviewStep(user, DECK_READY_PREVIEW, {
      commits: [
        () =>
          jsonResponse(
            { error: { code: "profile_deck_name_exists", message: "You already have a deck named Burn." } },
            { status: 409 }
          ),
        () => jsonResponse({ error: { code: "validation_error", message: "body.name: internal detail" } }, { status: 422 })
      ]
    });
    await continueToConfirmation(user, dialog, DECK_CONFIRM_HEADING);
    const nameInput = within(dialog).getByRole("textbox", { name: "Deck name" });
    await user.type(nameInput, "Burn");
    await user.click(namedButton(dialog, "Create Profile Deck"));

    expect(alertParagraphs(await within(dialog).findByRole("alert"))).toEqual([
      NOTHING_CHANGED,
      "You already have a deck named Burn."
    ]);
    await user.clear(nameInput);
    await user.type(nameInput, "Burn 2");
    await user.click(namedButton(dialog, "Create Profile Deck"));

    await waitFor(() => expect(commitCalls(fetchMock)).toHaveLength(2));
    const alert = await within(dialog).findByRole("alert");
    await waitFor(() =>
      expect(alertParagraphs(alert)).toEqual([NOTHING_CHANGED, "Check the highlighted fields and try again."])
    );
    expect(alert.textContent).not.toContain("internal detail");
    expect(JSON.parse(String(commitCalls(fetchMock)[1]?.[1]?.body)).name).toBe("Burn 2");
  });

  // Only a structured backend error body vouches for the rollback (AID-098).
  it.each([
    ["a network failure", openVaultConfirmation, "Add to My Vault", () => Promise.reject(new TypeError("Failed to fetch"))],
    [
      "a server error without an error body",
      openVaultConfirmation,
      "Add to My Vault",
      () => new Response("Internal Server Error", { status: 500 })
    ],
    ["a rejection without an error body", openVaultConfirmation, "Add to My Vault", () => new Response(null, { status: 413 })],
    // The commit may have happened: a retry would add the Vault quantities twice.
    ["a Vault 200 whose body can't be read", openVaultConfirmation, "Add to My Vault", unreadableJson(200)],
    ["a deck 201 whose body can't be read", openDeckConfirmation, "Create Profile Deck", unreadableJson(201)]
  ] as const)("never claims nothing changed after %s and offers a reload instead of a retry", async (_label, open, action, commit) => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await open(user, { commits: [commit] });

    await user.click(namedButton(dialog, action));
    const alert = await within(dialog).findByRole("alert");
    expect(document.activeElement).toBe(alert);
    expect(alert.textContent).toBe(OUTCOME_UNKNOWN);
    expect(dialog.textContent).not.toContain("No changes were made");
    expect(namedButton(dialog, "Reload page")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: action })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Back" })).toBeNull();
    expect(commitCalls(fetchMock)).toHaveLength(1);
  });

  it("sends nothing when the confirmation is cancelled, closed or escaped", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openVaultConfirmation(user, { onClose });

    await user.click(namedButton(dialog, "Cancel"));
    await user.click(namedButton(dialog, "Close import"));
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(3);
    expectNoCommitRequest(fetchMock);
  });
});

describe("Profile import wizard on the Vault page", () => {
  const ONE_ROW = [previewRow(1, "exact", { quantity: 4, card_name: "Lightning Bolt", section: "mainboard", printing: BOLT })];

  // Opens the wizard from the Vault panel and moves a one-row preview to the confirmation step.
  async function importFromVaultPanel(
    user: ReturnType<typeof userEvent.setup>,
    destination: ImportPreview["destination"],
    commit: () => Response,
    pageFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = vaultRouteFetch()
  ) {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/imports/preview")) {
        return jsonResponse(previewEnvelope({ destination, total_rows: 1, counts: { ...NO_COUNTS, exact: 1 }, rows: ONE_ROW }));
      }
      if (url.includes("/imports/commit")) {
        return commit();
      }
      if (url.endsWith("/profile/me/decks/deck-9")) {
        return jsonResponse(profileDeckDetailEnvelope({ deckId: "deck-9", name: "Burn" }));
      }
      return pageFetch(input, init);
    }) as unknown as typeof fetch;
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    await user.click(within(vaultPanel).getByRole("button", { name: "Import" }));
    const dialog = screen.getByRole("dialog", { name: "Import cards" });
    await user.type(within(dialog).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
    await user.click(within(dialog).getByRole("radio", { name: destination === "profile_vault" ? "My Vault" : "New Profile Deck" }));
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    await user.click(continueButton(dialog));
    return { dialog, vaultPanel };
  }

  // The Import window (#475) opened by page "opener-page", moved to the confirmation step of a one-row preview.
  async function importInWindow(
    user: ReturnType<typeof userEvent.setup>,
    destination: ImportPreview["destination"],
    commit: () => Response
  ) {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/imports/preview")) {
        return jsonResponse(previewEnvelope({ destination, total_rows: 1, counts: { ...NO_COUNTS, exact: 1 }, rows: ONE_ROW }));
      }
      if (url.includes("/imports/commit")) {
        return commit();
      }
      return routeFetch(input, init);
    }) as unknown as typeof fetch;
    render(
      <MemoryRouter initialEntries={["/window/import?opener=opener-page"]}>
        <AppRoutes />
      </MemoryRouter>
    );
    const panel = await screen.findByRole("region", { name: "Import cards" });
    await user.type(within(panel).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
    await user.click(within(panel).getByRole("radio", { name: destination === "profile_vault" ? "My Vault" : "New Profile Deck" }));
    await user.click(previewButton(panel));
    await within(panel).findByRole("heading", { name: REVIEW_HEADING });
    await user.click(continueButton(panel));
    return panel;
  }

  // No BroadcastChannel, and storage refuses PSL's messages, as a full or denied localStorage does: nothing goes out.
  function refuseAnnouncements() {
    vi.stubGlobal("BroadcastChannel", undefined);
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const setItem = Storage.prototype.setItem;
    const refuse = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key: string, value: string) {
        if (key === "psl") {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        }
        setItem.call(this, key, value);
      });
    onTestFinished(() => refuse.mockRestore());
  }

  // Another PSL page or window on the "psl" channel, recording what it hears.
  function listenAsAnotherPage() {
    const channel = new BroadcastChannel("psl");
    const heard = vi.fn();
    channel.onmessage = (event: MessageEvent) => heard(event.data);
    onTestFinished(() => channel.close());
    return { channel, heard };
  }

  it("shows the imported cards in the Vault as saved, so the next Vault save keeps them", async () => {
    const user = userEvent.setup();
    const { dialog, vaultPanel } = await importFromVaultPanel(user, "profile_vault", () =>
      jsonResponse(profileVaultEnvelope())
    );
    await user.click(namedButton(dialog, "Add to My Vault"));
    await user.click(await within(dialog).findByRole("button", { name: "Open Vault" }));

    expect(screen.queryByRole("dialog", { name: "Import cards" })).toBeNull();
    // The Vault started empty; the open pane lists the imported cards with no search.
    expect(await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(namedButton(vaultPanel, "Save Vault").disabled).toBe(true);
  });

  it("keeps the earlier cards, the imported quantities and a later edit in the next full Vault save", async () => {
    const savedBodies: unknown[] = [];
    const routeFetch = vaultRouteFetch();
    const pageFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!requestUrl(input).pathname.endsWith("/profile/me/vault")) {
        return routeFetch(input, init);
      }
      if (init?.method === "PUT") {
        savedBodies.push(JSON.parse(String(init.body)));
      }
      // Before the import the Vault holds one Serra Angel.
      return jsonResponse(
        profileVaultEnvelope({ items: [{ card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }] })
      );
    };
    const user = userEvent.setup();
    const { dialog, vaultPanel } = await importFromVaultPanel(
      user,
      "profile_vault",
      // The import added 4 Lightning Bolt to it.
      () =>
        jsonResponse(
          profileVaultEnvelope({
            items: [
              { card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 4, seasonFloorQuantity: 0 },
              { card: PROFILE_VAULT_SERRA_ANGEL_CARD, personalQuantity: 1, seasonFloorQuantity: 0 }
            ],
            version: "vault-after-import"
          })
        ),
      pageFetch
    );
    await user.click(namedButton(dialog, "Add to My Vault"));
    await user.click(await within(dialog).findByRole("button", { name: "Open Vault" }));

    // One more Lightning Bolt from Card Search, then the full-replacement save.
    const searchPanel = await openSourceFromHome(user, "Card Search", "right");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(namedButton(vaultPanel, "Save Vault"));
    await confirmStep(user, "Save Vault");

    await waitFor(() => expect(savedBodies).toHaveLength(1));
    const savedBody = savedBodies[0] as { items: unknown[]; vault_version: string };
    expect(savedBody.items).toHaveLength(2);
    expect(savedBody.items).toEqual(
      expect.arrayContaining([
        { card_printing_id: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id, finish: "nonfoil", personal_quantity: 5 },
        { card_printing_id: PROFILE_VAULT_SERRA_ANGEL_CARD.id, finish: "nonfoil", personal_quantity: 1 }
      ])
    );
    // The import changed the Vault, so the save is made against the imported Vault's version.
    expect(savedBody.vault_version).toBe("vault-after-import");
  });

  it("shows the in-page Import with a note when the browser blocks its window", async () => {
    const user = userEvent.setup();
    const { dialog } = await importFromVaultPanel(user, "profile_vault", () => jsonResponse(profileVaultEnvelope()));

    expect(within(dialog).getByText("Your browser blocked the window, so it's shown here.")).toBeTruthy();
    // The note is no status message: the import's result stays the only one.
    await user.click(namedButton(dialog, "Add to My Vault"));
    const toast = await findSuccessToast("Added 1 row, 4 cards in total, to My Vault.");
    expect(toast.getAttribute("role")).toBe("status");
  });

  it("opens Import in its own window, answers it about unsaved Vault changes, and takes what it imported", async () => {
    vi.mocked(window.open).mockReturnValue({ focus: vi.fn() } as unknown as Window);
    let imported = false;
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input);
      if (url.pathname.endsWith("/profile/me/vault")) {
        return jsonResponse(
          imported
            ? profileVaultEnvelope({ items: [{ card: PROFILE_VAULT_LIGHTNING_BOLT_CARD, personalQuantity: 4, seasonFloorQuantity: 0 }] })
            : profileVaultEnvelope()
        );
      }
      if (url.pathname.endsWith("/profile/me/decks/deck-9")) {
        return jsonResponse(profileDeckDetailEnvelope({ deckId: "deck-9", name: "Burn" }));
      }
      return routeFetch(input, init);
    }) as unknown as typeof fetch;
    const importWindow = listenAsAnotherPage();
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");

    await user.click(within(vaultPanel).getByRole("button", { name: "Import" }));
    expect(window.open).toHaveBeenCalledWith(`/window/import?opener=${PAGE_ID}`, "psl-import", "popup,width=1100,height=850");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Before a Vault import the window asks whether this page's Vault has unsaved changes.
    importWindow.channel.postMessage({ from: "import-window", pageId: PAGE_ID, type: "vault-draft-query" });
    await waitFor(() => {
      expect(importWindow.heard).toHaveBeenCalledWith(
        expect.objectContaining({ dirty: false, pageId: PAGE_ID, type: "vault-draft" })
      );
    });

    // It imported 4 Lightning Bolt into My Vault, then a deck it opens on this page.
    imported = true;
    importWindow.channel.postMessage({ from: "import-window", type: "vault-changed" });
    expect(await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    importWindow.channel.postMessage({
      deck: normalizeProfileDeckEnvelope(profileDeckEnvelope({ cardCount: 4, deckId: "deck-9", name: "Burn" })),
      from: "import-window",
      type: "profile-deck-imported"
    });
    importWindow.channel.postMessage({ deckId: "deck-9", from: "import-window", pageId: PAGE_ID, type: "open-deck" });
    expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
  });

  it("answers the Import window's commands, reloads for it, and tells it the Vault is clean when the page closes (#755)", async () => {
    const routeFetch = vaultRouteFetch();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestUrl(input).pathname.endsWith("/profile/me/decks/deck-9")) {
        return jsonResponse(profileDeckDetailEnvelope({ deckId: "deck-9", name: "Burn" }));
      }
      return routeFetch(input, init);
    }) as unknown as typeof fetch;
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const importWindow = listenAsAnotherPage();
    const page = renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    // The page subscribes in an effect after it shows, and a message posted before that never reaches it.
    importWindow.channel.postMessage({ from: "import-window", pageId: PAGE_ID, type: "vault-draft-query" });
    await waitFor(() => {
      expect(importWindow.heard).toHaveBeenCalledWith(expect.objectContaining({ pageId: PAGE_ID, type: "vault-draft" }));
    });

    // Open Deck is answered once the deck is open, so the window can close (#755).
    importWindow.channel.postMessage({
      deck: normalizeProfileDeckEnvelope(profileDeckEnvelope({ cardCount: 4, deckId: "deck-9", name: "Burn" })),
      from: "import-window",
      type: "profile-deck-imported"
    });
    importWindow.channel.postMessage({ deckId: "deck-9", from: "import-window", pageId: PAGE_ID, requestId: "open-1", type: "open-deck" });
    expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
    await waitFor(() => {
      expect(importWindow.heard).toHaveBeenCalledWith(expect.objectContaining({ requestId: "open-1", type: "opener-reply" }));
    });

    // Reload page after an unknown import outcome reloads this page, once, and only for the page it names.
    importWindow.channel.postMessage({ from: "import-window", pageId: "another-page", requestId: "reload-other", type: "reload-page" });
    importWindow.channel.postMessage({ from: "import-window", pageId: PAGE_ID, requestId: "reload-1", type: "reload-page" });
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(importWindow.heard).toHaveBeenCalledWith(expect.objectContaining({ requestId: "reload-1", type: "opener-reply" }));
    expect(importWindow.heard).not.toHaveBeenCalledWith(expect.objectContaining({ requestId: "reload-other" }));

    // Leaving the page drops its unsaved Vault changes, so an open Import window stops waiting on them.
    importWindow.heard.mockClear();
    page.unmount();
    await waitFor(() => {
      expect(importWindow.heard).toHaveBeenCalledWith(expect.objectContaining({ dirty: false, pageId: PAGE_ID, type: "vault-draft" }));
    });
  });

  // This page can miss the import's announcement (it was on another page then), so Open Deck loads the deck by its
  // id, with its cards, before it answers; a deck it can't load is refused and nothing opens (#755).
  it("opens an imported deck it never heard about with its cards, and refuses one it can't load (#755)", async () => {
    const routeFetch = vaultRouteFetch();
    let releaseDeckList!: () => void;
    const deckListHeld = new Promise<void>((resolve) => {
      releaseDeckList = resolve;
    });
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = requestUrl(input);
      if (pathname.endsWith("/profile/me/decks") && !init?.method) {
        await deckListHeld;
      }
      if (pathname.endsWith("/profile/me/decks/deck-9")) {
        return jsonResponse(
          profileDeckDetailEnvelope({
            cards: [
              {
                ...PROFILE_VAULT_LIGHTNING_BOLT_CARD,
                cardId: PROFILE_VAULT_LIGHTNING_BOLT_CARD.id,
                selectedCardId: "selected-bolt"
              }
            ],
            deckId: "deck-9",
            minimumLegalCardCount: 40,
            name: "Burn"
          })
        );
      }
      if (pathname.endsWith("/profile/me/decks/deck-gone")) {
        return jsonResponse({ error: { code: "profile_deck_not_found", message: "Deck not found." } }, { status: 404 });
      }
      return routeFetch(input, init);
    }) as unknown as typeof fetch;
    const importWindow = listenAsAnotherPage();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    importWindow.channel.postMessage({ from: "import-window", pageId: PAGE_ID, type: "vault-draft-query" });
    await waitFor(() => {
      expect(importWindow.heard).toHaveBeenCalledWith(expect.objectContaining({ pageId: PAGE_ID, type: "vault-draft" }));
    });
    const reply = (requestId: string) =>
      importWindow.heard.mock.calls.map(([message]) => message).find((message) => message.requestId === requestId);

    importWindow.channel.postMessage({ deckId: "deck-gone", from: "import-window", pageId: PAGE_ID, requestId: "gone-1", type: "open-deck" });
    await waitFor(() => expect(reply("gone-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" })));
    expect(screen.queryByRole("region", { name: "Decks" })).toBeNull();

    // No profile-deck-imported first, and the deck list still loading.
    importWindow.channel.postMessage({ deckId: "deck-9", from: "import-window", pageId: PAGE_ID, requestId: "open-1", type: "open-deck" });
    const deckPanel = await screen.findByRole("region", { name: "Burn" });
    expect(await within(deckPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    await waitFor(() => expect(reply("open-1")).toEqual(expect.objectContaining({ type: "opener-reply" })));
    expect(reply("open-1")?.refused).toBeUndefined();
    expect(within(deckPanel).queryByText("Empty deck")).toBeNull();

    releaseDeckList();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(within(screen.getByRole("region", { name: "Burn" })).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
  });

  // Open Deck is answered as taken only by the workspace that shows the deck (#755): a page that left the Vault while
  // the deck loaded, an Open Deck whose load a newer one overtook, or one another deck replaced, is refused, so the
  // Import window stays open to try again. The imported deck is never touched.
  describe("Open Deck answered only for the deck the workspace shows (#755)", () => {
    function burnDetail(deckId = "deck-9", name = "Burn", card = PROFILE_VAULT_LIGHTNING_BOLT_CARD) {
      return jsonResponse(
        profileDeckDetailEnvelope({
          cards: [{ ...card, cardId: card.id, selectedCardId: `selected-${card.id}` }],
          deckId,
          name
        })
      );
    }

    const deckLoadFailure = () => jsonResponse({ error: { code: "server_error", message: "Down." } }, { status: 500 });
    const leftPane = () => document.getElementById("vault-workspace-pane") as HTMLElement;
    const rightPane = () => document.getElementById("deck-builder-workspace-pane") as HTMLElement;

    // Each deck's detail loads wait for the test to answer them, in order.
    async function openVaultWithHeldDecks() {
      const routeFetch = vaultRouteFetch();
      const heldLoads: Record<string, Array<(response: Response) => void>> = {};
      const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const deckId = /\/profile\/me\/decks\/(deck-[^/]+)$/.exec(requestUrl(input).pathname)?.[1];
        if (deckId && !init?.method) {
          return new Promise<Response>((resolve) => {
            heldLoads[deckId] = [...(heldLoads[deckId] ?? []), resolve];
          });
        }
        return routeFetch(input, init);
      });
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      const importWindow = listenAsAnotherPage();
      const page = renderVaultRoute();
      await screen.findByRole("group", { name: "Workspace panes" });
      importWindow.channel.postMessage({ from: "import-window", pageId: PAGE_ID, type: "vault-draft-query" });
      await waitFor(() => {
        expect(importWindow.heard).toHaveBeenCalledWith(expect.objectContaining({ pageId: PAGE_ID, type: "vault-draft" }));
      });
      const reply = (requestId: string) =>
        importWindow.heard.mock.calls.map(([message]) => message).find((message) => message.requestId === requestId);
      // The page lists the deck before the window asks to open it.
      const announceImported = async (deckId: string, name: string) => {
        importWindow.channel.postMessage({
          deck: normalizeProfileDeckEnvelope(profileDeckEnvelope({ cardCount: 4, deckId, name })),
          from: "import-window",
          type: "profile-deck-imported"
        });
        await settleMessages();
      };
      const askOpenDeck = (deckId: string, requestId: string) =>
        importWindow.channel.postMessage({ deckId, from: "import-window", pageId: PAGE_ID, requestId, type: "open-deck" });
      const loadsOf = (deckId: string) => heldLoads[deckId] ?? [];
      const deckWrites = () =>
        fetchMock.mock.calls.filter(([input, init]) => init?.method && requestUrl(input).pathname.includes("/decks"));
      return { announceImported, askOpenDeck, deckWrites, loadsOf, page, reply };
    }

    const settleMessages = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    it.each([
      ["it heard about", true],
      ["it never heard about", false]
    ])("refuses Open Deck for a deck %s once the page left the Vault while it loaded", async (_case, isAnnounced) => {
      const { announceImported, askOpenDeck, deckWrites, loadsOf, page, reply } = await openVaultWithHeldDecks();
      if (isAnnounced) {
        await announceImported("deck-9", "Burn");
      }
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));

      // The commissioner navigates away in this tab, then the deck answers.
      page.unmount();
      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();

      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
      expect(deckWrites()).toEqual([]);
    });

    it("refuses an Open Deck whose load a newer one overtook and that one failed, and takes a retry", async () => {
      const { announceImported, askOpenDeck, deckWrites, loadsOf, reply } = await openVaultWithHeldDecks();
      await announceImported("deck-9", "Burn");
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));
      askOpenDeck("deck-9", "open-2");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(2));

      // The newer load fails, then the overtaken one answers: neither Open Deck is taken.
      loadsOf("deck-9")[1](jsonResponse({ error: { code: "server_error", message: "Down." } }, { status: 500 }));
      await waitFor(() => expect(reply("open-2")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" })));
      // A failed load opened nothing, so the window may say the deck didn't open (#797).
      expect(reply("open-2")?.unconfirmed).toBeUndefined();
      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();
      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));

      // The window tries again, and that load opens the deck.
      askOpenDeck("deck-9", "open-3");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(3));
      loadsOf("deck-9")[2](burnDetail());
      await waitFor(() => expect(reply("open-3")).toEqual(expect.objectContaining({ type: "opener-reply" })));
      expect(reply("open-3")?.refused).toBeUndefined();
      expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
      expect(deckWrites()).toEqual([]);
    });

    it("refuses an Open Deck once another deck opened while it loaded", async () => {
      const { announceImported, askOpenDeck, loadsOf, reply } = await openVaultWithHeldDecks();
      await announceImported("deck-9", "Burn");
      await announceImported("deck-8", "Ramp");
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));
      askOpenDeck("deck-8", "open-2");
      await waitFor(() => expect(loadsOf("deck-8")).toHaveLength(1));
      // Each deck has its own cards, so Ramp showing Burn's would fail (#797).
      loadsOf("deck-8")[0](burnDetail("deck-8", "Ramp", PROFILE_VAULT_SERRA_ANGEL_CARD));
      await waitFor(() => expect(reply("open-2")).toEqual(expect.objectContaining({ type: "opener-reply" })));
      expect(reply("open-2")?.refused).toBeUndefined();

      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();
      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
      const ramp = screen.getByRole("region", { name: "Ramp" });
      expect(await within(ramp).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
      expect(within(ramp).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
    });

    // The deck opened, but the other pane changed while it loaded: the page can't tell that from the deck being left,
    // so it answers that it can't confirm the deck opened, not that it couldn't open it (#797).
    it("can't confirm an Open Deck whose deck opened while the other pane changed", async () => {
      const { announceImported, askOpenDeck, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      await announceImported("deck-9", "Burn");
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));

      await user.click(screen.getByRole("button", { name: "Open right Card search" }));
      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();

      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply", unconfirmed: true }));
      const deck = within(leftPane()).getByRole("region", { name: "Burn" });
      expect(await within(deck).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
      expect(rightPane().getAttribute("aria-label")).toBe("Card search");
    });

    // Creating a deck opens it, so an Open Deck still loading no longer has its deck shown (AID-681, #797).
    it("refuses an Open Deck when a new deck opened while it loaded", async () => {
      const { askOpenDeck, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Open right Decks" }));
      await user.click(await screen.findByRole("button", { name: /^New deck$/i }));
      await user.type(screen.getByLabelText("Deck name"), "Fresh");
      await user.click(screen.getByRole("button", { name: "Save" }));
      // The window asks for a deck this page never heard about while the new deck waits on its confirmation.
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));
      await confirmStep(user, "Create deck");
      // The new deck loads its own detail before it opens (#810).
      await waitFor(() => expect(loadsOf("deck-1")).toHaveLength(1));
      loadsOf("deck-1")[0](jsonResponse(profileDeckDetailEnvelope({ deckId: "deck-1", name: "Fresh" })));
      expect(await screen.findByRole("region", { name: "Fresh" })).toBeTruthy();

      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();
      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
      expect(screen.getByRole("region", { name: "Fresh" })).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Burn" })).toBeNull();
    });

    // Deleting the open deck leaves the deck editor, so its Open Deck still loading is never answered yes (AID-681, #797).
    it("refuses an Open Deck whose deck was deleted while it loaded", async () => {
      const { announceImported, askOpenDeck, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      await announceImported("deck-1", "Burn");
      askOpenDeck("deck-1", "open-1");
      await waitFor(() => expect(loadsOf("deck-1")).toHaveLength(1));

      const deck = await screen.findByRole("region", { name: "Burn" });
      await user.click(within(deck).getByLabelText("More deck actions"));
      await user.click(within(deck).getByRole("button", { name: "Delete deck" }));
      await confirmStep(user, "Delete deck");
      expect(await screen.findByText("Deck deleted.")).toBeTruthy();

      loadsOf("deck-1")[0](burnDetail("deck-1"));
      await settleMessages();
      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
      expect(screen.queryByRole("region", { name: "Burn" })).toBeNull();
    });

    // A collapsed desktop pane hides its module, so the pane the deck opens in expands, as on small screens it becomes
    // the shown one.
    it("expands the collapsed pane it opens the deck in", async () => {
      const { announceImported, askOpenDeck, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      await openSourceFromHome(user, "Vault");
      await user.click(screen.getByRole("button", { name: "Collapse right pane" }));
      expect(screen.getByRole("button", { name: /^Expand right pane/ }).getAttribute("aria-expanded")).toBe("false");

      await announceImported("deck-9", "Burn");
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));
      loadsOf("deck-9")[0](burnDetail());
      await waitFor(() => expect(reply("open-1")).toEqual(expect.objectContaining({ type: "opener-reply" })));

      expect(reply("open-1")?.refused).toBeUndefined();
      const toggle = screen.getByRole("button", { name: "Collapse right pane" });
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(toggle.closest(".psl-deck-builder-pane")?.contains(screen.getByRole("region", { name: "Burn" }))).toBe(true);
      expect(toggle.closest(".psl-deck-builder-pane")?.className).not.toContain("psl-vault-pane-collapsed");
    });

    // Leaving the deck while it loads, by ‹ Decks or by switching its pane to another module, means it never showed:
    // that Open Deck is refused, and the window's retry opens it (AID-681).
    it("refuses an Open Deck whose deck was left for the deck library while it loaded, and takes a retry", async () => {
      const { announceImported, askOpenDeck, deckWrites, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      await announceImported("deck-9", "Burn");
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));

      await user.click(await screen.findByRole("button", { name: "Back to Decks" }));
      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();
      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
      expect(screen.queryByRole("region", { name: "Burn" })).toBeNull();

      askOpenDeck("deck-9", "open-2");
      await waitFor(() => expect(reply("open-2")).toEqual(expect.objectContaining({ type: "opener-reply" })));
      expect(reply("open-2")?.refused).toBeUndefined();
      expect(await within(screen.getByRole("region", { name: "Burn" })).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
      expect(deckWrites()).toEqual([]);
    });

    it("refuses an Open Deck whose pane switched off Decks while it loaded", async () => {
      const { announceImported, askOpenDeck, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      await announceImported("deck-9", "Burn");
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));

      await user.click(within(await screen.findByRole("region", { name: "Burn" })).getByRole("tab", { name: "Card search" }));
      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();
      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
      expect(screen.queryByRole("region", { name: "Burn" })).toBeNull();
      expect(screen.getByRole("region", { name: "Card search" })).toBeTruthy();
    });

    // A deck the page never heard about, asked for twice because the window stopped waiting on the first: only the
    // newer Open Deck may answer yes and open it, whichever load answers first (AID-681).
    it.each([
      ["the first load answers first, then the newer one", [0, 1], "ok"],
      ["the newer load answers first, then the first one", [1, 0], "ok"],
      ["the newer load fails first, then the first one answers", [1, 0], "newer fails"]
    ])("answers only the newer of two Open Decks for an unannounced deck when %s", async (_case, order, outcome) => {
      const { askOpenDeck, deckWrites, loadsOf, reply } = await openVaultWithHeldDecks();
      askOpenDeck("deck-9", "open-a");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));
      askOpenDeck("deck-9", "open-b");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(2));

      // Each load answers with its own cards (Lightning Bolt for A, Serra Angel for B), so the deck showing A's would
      // fail (#797).
      for (const index of order) {
        loadsOf("deck-9")[index](
          index === 0 ? burnDetail() : outcome === "newer fails" ? deckLoadFailure() : burnDetail("deck-9", "Burn", PROFILE_VAULT_SERRA_ANGEL_CARD)
        );
        await settleMessages();
      }

      expect(reply("open-a")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
      if (outcome === "newer fails") {
        expect(reply("open-b")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply" }));
        expect(screen.queryByRole("region", { name: "Burn" })).toBeNull();
      } else {
        expect(reply("open-b")).toEqual(expect.objectContaining({ type: "opener-reply" }));
        expect(reply("open-b")?.refused).toBeUndefined();
        expect(screen.getAllByRole("region", { name: "Burn" })).toHaveLength(1);
        const deck = screen.getByRole("region", { name: "Burn" });
        expect(await within(deck).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
        expect(within(deck).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
      }
      expect(document.querySelectorAll("#deck-builder-panel").length).toBeLessThanOrEqual(1);
      expect(deckWrites()).toEqual([]);
    });

    // The panes may change while an unannounced deck loads: the deck never lands in a second Decks pane, and the
    // other pane stays as the player left it (AID-681).
    it("never opens a second Decks pane when one opened while an unannounced deck loaded", async () => {
      const { askOpenDeck, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));

      await user.click(screen.getByRole("button", { name: "Open right Decks" }));
      loadsOf("deck-9")[0](burnDetail());
      await waitFor(() => expect(reply("open-1")).toEqual(expect.objectContaining({ type: "opener-reply" })));
      if (reply("open-1")?.refused) {
        // The window tries again, and that load opens the deck.
        askOpenDeck("deck-9", "open-2");
        await waitFor(() => expect(loadsOf("deck-9").length).toBeGreaterThan(1));
        loadsOf("deck-9")[1](burnDetail());
        await waitFor(() => expect(reply("open-2")).toEqual(expect.objectContaining({ type: "opener-reply" })));
        expect(reply("open-2")?.refused).toBeUndefined();
      }

      expect(document.querySelectorAll("#deck-builder-panel")).toHaveLength(1);
      const deck = await within(rightPane()).findByRole("region", { name: "Burn" });
      expect(await within(deck).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
      expect(leftPane().getAttribute("aria-label")).toBe("Left home");
      await user.click(within(leftPane()).getByRole("button", { name: "Open left Card search" }));
      expect(leftPane().getAttribute("aria-label")).toBe("Card search");
    });

    // The player opened the same deck from the list while its unannounced load was out, so it may well show: the
    // stale load can't confirm it, and its older details never land over the ones the player opened (#797).
    it("can't confirm an unannounced Open Deck whose deck the player opened from the list meanwhile", async () => {
      const { announceImported, askOpenDeck, deckWrites, loadsOf, reply } = await openVaultWithHeldDecks();
      const user = userEvent.setup();
      askOpenDeck("deck-9", "open-1");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(1));
      await announceImported("deck-9", "Burn");

      await openDeckFromHome(user, "Burn");
      await waitFor(() => expect(loadsOf("deck-9")).toHaveLength(2));
      loadsOf("deck-9")[1](burnDetail("deck-9", "Burn", PROFILE_VAULT_SERRA_ANGEL_CARD));
      const deck = await screen.findByRole("region", { name: "Burn" });
      expect(await within(deck).findByRole("article", { name: "Serra Angel" })).toBeTruthy();
      loadsOf("deck-9")[0](burnDetail());
      await settleMessages();

      expect(reply("open-1")).toEqual(expect.objectContaining({ refused: true, type: "opener-reply", unconfirmed: true }));
      expect(within(screen.getByRole("region", { name: "Burn" })).getByRole("article", { name: "Serra Angel" })).toBeTruthy();
      expect(within(screen.getByRole("region", { name: "Burn" })).queryByRole("article", { name: "Lightning Bolt" })).toBeNull();
      expect(deckWrites()).toEqual([]);
    });
  });

  it("keeps unsaved Vault changes when another window changes the saved Vault, and says the Vault has them", async () => {
    const routeFetch = vaultRouteFetch();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => routeFetch(input, init));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const vaultLoads = () =>
      fetchMock.mock.calls.filter(([input, init]) => requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method)
        .length;
    const importWindow = listenAsAnotherPage();
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const searchPanel = await openSourceFromHome(user, "Card Search", "right");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);

    await waitFor(() => {
      expect(importWindow.heard).toHaveBeenCalledWith(expect.objectContaining({ dirty: true, pageId: PAGE_ID, type: "vault-draft" }));
    });
    const loadsBefore = vaultLoads();
    importWindow.channel.postMessage({ from: "import-window", type: "vault-changed" });
    // Messages arrive in order, so once this query is answered the Vault change has been seen.
    importWindow.heard.mockClear();
    importWindow.channel.postMessage({ from: "import-window", pageId: PAGE_ID, type: "vault-draft-query" });
    await waitFor(() => expect(importWindow.heard).toHaveBeenCalled());

    expect(vaultLoads()).toBe(loadsBefore);
    expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(namedButton(vaultPanel, "Save Vault").disabled).toBe(false);
  });

  it("keeps a card dropped into the Vault while another window's change reloads the Vault", async () => {
    const routeFetch = vaultRouteFetch();
    let releaseReload: (() => void) | null = null;
    let vaultLoads = 0;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestUrl(input).pathname.endsWith("/profile/me/vault") && !init?.method) {
        vaultLoads += 1;
        // The reload after the other window's change waits until the test lets it answer.
        if (vaultLoads === 2) {
          await new Promise<void>((resolve) => {
            releaseReload = resolve;
          });
        }
      }
      return routeFetch(input, init);
    }) as unknown as typeof fetch;
    const importWindow = listenAsAnotherPage();
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const searchPanel = await openSourceFromHome(user, "Card Search", "right");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));

    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query ?? "");
    importWindow.channel.postMessage({ from: "import-window", type: "vault-changed" });
    await waitFor(() => expect(releaseReload).not.toBeNull());
    // The Vault shows its loading line while the reload is out, but takes the drop.
    const tile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(tile, vaultPanel);
    // The reload answers with the saved Vault, which has no Lightning Bolt; the unsaved one stays.
    await act(async () => {
      releaseReload?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(within(vaultPanel).getByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(namedButton(vaultPanel, "Save Vault").disabled).toBe(false);
  });

  it("keeps a Vault save when the reload sent before it answers after it", async () => {
    const routeFetch = vaultRouteFetch();
    const emptyVault = profileVaultEnvelope({ items: [], version: "vault-v1" });
    let releaseReload: (() => void) | null = null;
    let vaultLoads = 0;
    const sentVersions: unknown[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (requestUrl(input).pathname.endsWith("/profile/me/vault")) {
        if (init?.method === "PUT") {
          sentVersions.push((JSON.parse(String(init.body)) as { vault_version: unknown }).vault_version);
          return jsonResponse(profileVaultEnvelope({ personalQuantity: 1, seasonFloorQuantity: 0, version: "vault-v2" }));
        }
        vaultLoads += 1;
        // The reload after the other window's change answers with the Vault as it stood, once the test lets it.
        if (vaultLoads === 2) {
          await new Promise<void>((resolve) => {
            releaseReload = resolve;
          });
        }
        return jsonResponse(emptyVault);
      }
      return routeFetch(input, init);
    }) as unknown as typeof fetch;
    const importWindow = listenAsAnotherPage();
    const user = userEvent.setup();
    renderVaultRoute();
    await screen.findByRole("group", { name: "Workspace panes" });
    const vaultPanel = await openSourceFromHome(user, "Vault");
    const searchPanel = await openSourceFromHome(user, "Card Search", "right");
    await user.click(within(vaultPanel).getByRole("button", { name: "Search" }));
    await searchPaneCards(user, searchPanel, BASE_LIGHTNING_BOLT_CARD.query ?? "");

    importWindow.channel.postMessage({ from: "import-window", type: "vault-changed" });
    await waitFor(() => expect(releaseReload).not.toBeNull());
    const tile = await findNamedCardTile(searchPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(within(tile).getByRole("checkbox", { name: "Select Lightning Bolt" }));
    dragSelectedTileToTarget(tile, vaultPanel);
    await user.click(namedButton(vaultPanel, "Save Vault"));
    await confirmStep(user, "Save Vault");
    await waitFor(() => expect(namedButton(vaultPanel, "Save Vault").disabled).toBe(true));

    await act(async () => {
      releaseReload?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(await within(vaultPanel).findByRole("article", { name: "Lightning Bolt" })).toBeTruthy();
    expect(namedButton(vaultPanel, "Save Vault").disabled).toBe(true);
    // The next save goes against the saved version, not the reload's older one.
    await addSearchCardToVault(user, searchPanel, vaultPanel, BASE_LIGHTNING_BOLT_CARD);
    await user.click(namedButton(vaultPanel, "Save Vault"));
    await confirmStep(user, "Save Vault");
    await waitFor(() => expect(sentVersions).toEqual(["vault-v1", "vault-v2"]));
  });

  // The page that opened the window couldn't load the deck, or can't confirm it opened: the window says which, stays
  // open, and a retry can work (#755, #797).
  it.each([
    ["refuses Open Deck", { refused: true }, "The PSL page that opened this window couldn't open the deck. Try again, or open it from there."],
    [
      "can't confirm the deck opened",
      { refused: true, unconfirmed: true },
      "Couldn't confirm the deck opened. Check the PSL page or try again."
    ]
  ])("keeps the Import window open when the page that opened it %s, and closes on a retry it takes", async (_case, refusal, message) => {
    const opener = listenAsAnotherPage();
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();
    const panel = await importInWindow(user, "profile_deck", () =>
      jsonResponse(profileDeckEnvelope({ cardCount: 4, deckId: "deck-9", name: "Burn" }), { status: 201 })
    );
    await user.type(within(panel).getByRole("textbox", { name: "Deck name" }), "Burn");
    await user.click(namedButton(panel, "Create Profile Deck"));
    let openDeckAsks = 0;
    opener.channel.onmessage = (event: MessageEvent) => {
      const message = event.data as { requestId?: string; type: string };
      if (message.type === "open-deck") {
        openDeckAsks += 1;
        opener.channel.postMessage({
          from: "opener-page",
          requestId: message.requestId,
          type: "opener-reply",
          ...(openDeckAsks === 1 ? refusal : {})
        });
      }
    };

    await user.click(await within(panel).findByRole("button", { name: "Open Deck" }));
    expect((await screen.findByRole("alert")).textContent).toBe(message);
    expect(close).not.toHaveBeenCalled();

    await user.click(within(panel).getByRole("button", { name: "Open Deck" }));
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });

  it("keeps the Import window open and says so when Open Deck cannot reach the page that opened it", async () => {
    refuseAnnouncements();
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();
    const panel = await importInWindow(user, "profile_deck", () =>
      jsonResponse(profileDeckEnvelope({ cardCount: 4, deckId: "deck-9", name: "Burn" }), { status: 201 })
    );
    await user.type(within(panel).getByRole("textbox", { name: "Deck name" }), "Burn");
    await user.click(namedButton(panel, "Create Profile Deck"));
    await user.click(await within(panel).findByRole("button", { name: "Open Deck" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't reach the PSL page that opened this window. Open the deck from there."
    );
    expect(close).not.toHaveBeenCalled();
  });

  it("shows an import in its own window as added when other pages cannot be told, with a note that they may not update", async () => {
    refuseAnnouncements();
    const user = userEvent.setup();
    const panel = await importInWindow(user, "profile_vault", () => jsonResponse(profileVaultEnvelope()));

    await user.click(namedButton(panel, "Add to My Vault"));

    expect(await within(panel).findByRole("heading", { name: "Added to My Vault" })).toBeTruthy();
    expect(screen.getByText("Other open PSL windows may not show this change until you reload them.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("imports in its own window, waiting on the opener's unsaved Vault changes and telling the other pages", async () => {
    const opener = listenAsAnotherPage();
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();
    const panel = await importInWindow(user, "profile_vault", () => jsonResponse(profileVaultEnvelope()));

    expect(screen.getByRole("heading", { level: 1, name: "Import cards" })).toBeTruthy();
    await waitFor(() => expect(document.title).toBe("Import cards · PSL"));
    expect(screen.queryByRole("dialog")).toBeNull();
    // With no pop-up title, each step's heading is an h2 under the window's h1 (#684).
    expect(headingProblems()).toEqual([]);
    expect(opener.heard).toHaveBeenCalledWith(expect.objectContaining({ pageId: "opener-page", type: "vault-draft-query" }));
    opener.channel.postMessage({ dirty: true, from: "opener-page", pageId: "opener-page", type: "vault-draft" });
    expect(await within(panel).findByText("Save your Vault changes before importing into My Vault.")).toBeTruthy();
    expect(namedButton(panel, "Add to My Vault").disabled).toBe(true);
    opener.channel.postMessage({ dirty: false, from: "opener-page", pageId: "opener-page", type: "vault-draft" });
    await waitFor(() => expect(namedButton(panel, "Add to My Vault").disabled).toBe(false));

    await user.click(namedButton(panel, "Add to My Vault"));
    expect(await within(panel).findByRole("heading", { level: 2, name: "Added to My Vault" })).toBeTruthy();
    expect(headingProblems()).toEqual([]);
    await waitFor(() => expect(opener.heard).toHaveBeenCalledWith(expect.objectContaining({ type: "vault-changed" })));
    await user.click(namedButton(panel, "Open Vault"));
    expect(close).toHaveBeenCalled();
  });

  it("creates a deck in its own window and opens it on the page that opened the window", async () => {
    const opener = listenAsAnotherPage();
    const close = vi.spyOn(window, "close").mockImplementation(() => undefined);
    onTestFinished(() => close.mockRestore());
    const user = userEvent.setup();
    const panel = await importInWindow(user, "profile_deck", () =>
      jsonResponse(profileDeckEnvelope({ cardCount: 4, deckId: "deck-9", name: "Burn" }), { status: 201 })
    );

    await user.type(within(panel).getByRole("textbox", { name: "Deck name" }), "Burn");
    await user.click(namedButton(panel, "Create Profile Deck"));
    // The page that opened the window answers once it has opened the deck (#755).
    opener.channel.onmessage = (event: MessageEvent) => {
      const message = event.data as { requestId?: string; type: string };
      opener.heard(message);
      if (message.type === "open-deck") {
        opener.channel.postMessage({ from: "opener-page", requestId: message.requestId, type: "opener-reply" });
      }
    };
    await user.click(await within(panel).findByRole("button", { name: "Open Deck" }));

    await waitFor(() => {
      expect(opener.heard).toHaveBeenCalledWith(
        expect.objectContaining({ deckId: "deck-9", pageId: "opener-page", type: "open-deck" })
      );
    });
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(opener.heard).toHaveBeenCalledWith(
      expect.objectContaining({ deck: expect.objectContaining({ id: "deck-9", name: "Burn" }), type: "profile-deck-imported" })
    );
    expect(close).toHaveBeenCalled();
  });

  it("adds the imported deck to the page and opens it from the result", async () => {
    const user = userEvent.setup();
    const { dialog } = await importFromVaultPanel(user, "profile_deck", () =>
      jsonResponse(profileDeckEnvelope({ cardCount: 4, deckId: "deck-9", name: "Burn" }), { status: 201 })
    );

    await user.type(within(dialog).getByRole("textbox", { name: "Deck name" }), "Burn");
    await user.click(namedButton(dialog, "Create Profile Deck"));
    await user.click(await within(dialog).findByRole("button", { name: "Open Deck" }));

    expect(screen.queryByRole("dialog", { name: "Import cards" })).toBeNull();
    expect(await screen.findByRole("region", { name: "Burn" })).toBeTruthy();
  });
});

// A phone-width screen, as matchMedia answers it.
function onPhone() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    addEventListener: () => undefined,
    matches: query === "(max-width: 768px)",
    media: query,
    removeEventListener: () => undefined
  }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
}

// With Bulma's rules under app.css's, as the browser has them.
const onDesktop = (element: Element | null | undefined, property: string | string[], states: string[] = []) =>
  browserCascadedValue(element as Element, property, states, DESKTOP_VIEWPORT);
const onPhoneScreen = (element: Element | null | undefined, property: string | string[]) =>
  browserCascadedValue(element as Element, property, [], PHONE_VIEWPORT);

// The step tracker as it reads: each step's mark and name, and the one it names as current.
function tracker(container: HTMLElement): { current: string | null; steps: string[] } {
  const items = within(within(container).getByRole("list", { name: "Steps" })).getAllByRole("listitem");
  return {
    current: items.find((item) => item.getAttribute("aria-current") === "step")?.textContent ?? null,
    steps: items.map((item) => item.textContent ?? "")
  };
}

function header(container: HTMLElement): HTMLElement {
  return container.querySelector("header") as HTMLElement;
}

function headerButtons(container: HTMLElement): (string | null)[] {
  return within(header(container))
    .getAllByRole("button")
    .map((button) => button.textContent || button.getAttribute("aria-label"));
}

// Line numbers of the rows drawn with the amber stripe.
function stripedLines(dialog: HTMLElement): string[] {
  return Array.from(dialog.querySelectorAll<HTMLTableRowElement>("tr.psl-import-row-blocking"), (row) => row.cells[0]?.textContent ?? "");
}

// Frames 1 to 6 of PSL mockups/psl-import-window-mockup.html.
describe("Import window drawn as its mockup (#794)", () => {
  it("marks the step it is on in the header, and checks the steps before it off", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, VAULT_READY_PREVIEW, { commits: [() => jsonResponse(profileVaultEnvelope())] });
    expect(tracker(header(dialog))).toEqual({ current: "2Review", steps: ["✓Source", "2Review", "3Confirm"] });

    await user.click(namedButton(dialog, "Back"));
    expect(tracker(dialog)).toEqual({ current: "1Source", steps: ["1Source", "2Review", "3Confirm"] });
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });

    await user.click(namedButton(dialog, "Import resolved rows only"));
    await continueToConfirmation(user, dialog, VAULT_CONFIRM_HEADING);
    expect(tracker(dialog)).toEqual({ current: "3Confirm", steps: ["✓Source", "✓Review", "3Confirm"] });

    await user.click(namedButton(dialog, "Add to My Vault"));
    await within(dialog).findByRole("heading", { name: "Added to My Vault" });
    expect(tracker(dialog)).toEqual({ current: null, steps: ["✓Source", "✓Review", "✓Confirm"] });
  });

  it("adds Worksheet to the tracker only for a workbook that needs the step", async () => {
    const user = userEvent.setup();
    const { dialog } = await openWorksheetStep(user, [
      worksheetRequiredResponse([
        { index: 0, name: "Pulls" },
        { index: 1, name: "Trades" }
      ]),
      jsonResponse(previewEnvelope({ filename: "book.xlsx", source_format: "xlsx" })),
      jsonResponse(previewEnvelope({ filename: "book.xlsx", source_format: "xlsx" }))
    ]);
    expect(tracker(dialog)).toEqual({ current: "2Worksheet", steps: ["✓Source", "2Worksheet", "3Review", "4Confirm"] });

    await user.click(within(dialog).getByRole("radio", { name: "Pulls" }));
    await user.click(continueButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(tracker(dialog)).toEqual({ current: "3Review", steps: ["✓Source", "✓Worksheet", "3Review", "4Confirm"] });

    // Back on the source step nothing is known about the next preview, and that one needs no worksheet.
    await user.click(namedButton(dialog, "Back"));
    await user.click(namedButton(dialog, "Back"));
    expect(tracker(dialog).steps).toEqual(["1Source", "2Review", "3Confirm"]);
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    expect(tracker(dialog).steps).toEqual(["✓Source", "2Review", "3Confirm"]);
  });

  it("draws the tracker at the mockup's sizes, smaller on a phone", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, VAULT_READY_PREVIEW);
    const [done, current, next] = Array.from(dialog.querySelectorAll(".psl-import-steps > li > span"));

    expect(onDesktop(current, "height")).toBe("1.75rem");
    expect(onDesktop(current, "padding")).toBe("0 0.625rem 0 0.25rem");
    expect(onDesktop(current, "box-shadow")).toBe("inset 0 0 0 1px var(--accent-gold)");
    expect(onDesktop(current, "color")).toBe("var(--accent-gold-hover)");
    expect(onDesktop(done, "box-shadow")).toBeUndefined();
    expect(onDesktop(next, "box-shadow")).toBeUndefined();
    expect(onDesktop(current?.querySelector("i"), "width")).toBe("1.25rem");
    expect(onDesktop(current?.querySelector("i"), "background")).toBe("var(--accent-gold)");
    expect(onPhoneScreen(current, "height")).toBe("1.5rem");
    expect(onPhoneScreen(current?.querySelector("i"), "width")).toBe("1.0625rem");
  });

  it("puts the emblem, the title, the steps and each step's buttons, once, in one header row", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, VAULT_READY_PREVIEW, { commits: [() => jsonResponse(profileVaultEnvelope())] });
    const all = () => within(dialog).getAllByRole("button").map((button) => button.textContent);

    expect(header(dialog).querySelector("img")?.getAttribute("src")).toBe("/psl-symbol.png");
    expect(within(header(dialog)).getByRole("heading", { level: 2, name: "Import cards" })).toBeTruthy();
    expect(headerButtons(dialog)).toEqual(["Back", "Close", "Continue", "Close import"]);
    expect(all().filter((name) => name === "Continue")).toHaveLength(1);
    expect(dialog.querySelector(".psl-vault-confirmation-actions")).toBeNull();
    expect(continueButton(dialog).className).toBe("button is-primary");

    await user.click(namedButton(dialog, "Back"));
    expect(headerButtons(dialog)).toEqual(["Cancel", "Preview import", "Close import"]);
    expect(previewButton(dialog).className).toBe("button is-primary");
    expect(namedButton(dialog, "Cancel").className).toBe("button is-ghost");
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: REVIEW_HEADING });
    await user.click(namedButton(dialog, "Import resolved rows only"));
    await continueToConfirmation(user, dialog, VAULT_CONFIRM_HEADING);
    expect(headerButtons(dialog)).toEqual(["Back", "Cancel", "Add to My Vault", "Close import"]);
    await user.click(namedButton(dialog, "Add to My Vault"));
    await within(dialog).findByRole("heading", { name: "Added to My Vault" });
    expect(headerButtons(dialog)).toEqual(["Close", "Open Vault", "Close import"]);
    expect(namedButton(dialog, "Open Vault").className).toBe("button is-primary");
  });

  it("keeps the header one row on a desktop, and pins its buttons under the step on a phone", () => {
    onPhone();
    const dialog = renderWizard();
    const actions = previewButton(dialog).parentElement as HTMLElement;
    const title = within(dialog).getByRole("heading", { name: "Import cards" });
    const body = dialog.querySelector(".psl-import-body");

    expect(onDesktop(header(dialog), "display")).toBe("flex");
    expect(onDesktop(header(dialog), "padding")).toBe("0.75rem 1rem");
    expect(onDesktop(title, "font-size")).toBe("1.25rem");
    expect(onDesktop(actions, "margin-left")).toBe("auto");

    // The header's parts join the dialog's own grid: the title and ×, the steps, the step itself, then its buttons.
    expect(onPhoneScreen(header(dialog), "display")).toBe("contents");
    expect(onPhoneScreen(dialog, "display")).toBe("grid");
    expect(onPhoneScreen(dialog, "grid-template-rows")).toBe("auto auto minmax(0, 1fr) auto");
    expect(onPhoneScreen(title, "grid-area")).toBe("1 / 1 / auto / span 2");
    expect(onPhoneScreen(dialog.querySelector(".psl-import-steps"), "grid-area")).toBe("2 / 1 / auto / span 2");
    expect(onPhoneScreen(body, "grid-area")).toBe("3 / 1 / auto / span 2");
    expect(onPhoneScreen(actions, "grid-area")).toBe("4 / 1 / auto / span 2");
    expect(onPhoneScreen(title, "font-size")).toBe("1rem");
    expect(onPhoneScreen(title, "text-transform")).toBe("none");
    expect(onPhoneScreen(header(dialog).querySelector("img"), "display")).toBe("none");
    // The buttons share the bar, and the plain one keeps its own width.
    expect(onPhoneScreen(previewButton(dialog), "flex")).toBe("1");
    expect(onPhoneScreen(namedButton(dialog, "Cancel"), "flex")).toBe("none");
  });

  it("makes Back the bar's plain button on a phone, and Cancel beside it a full one", async () => {
    onPhone();
    const user = userEvent.setup();
    const { dialog } = await openVaultConfirmation(user);

    expect(namedButton(dialog, "Back").className).toBe("button is-ghost");
    expect(namedButton(dialog, "Cancel").className).toBe("button");
  });

  it("fills its own window with the same header, named by an h1 and without the pop-up's ×", async () => {
    globalThis.fetch = vaultRouteFetch() as unknown as typeof fetch;
    render(
      <MemoryRouter initialEntries={["/window/import?opener=opener-page"]}>
        <AppRoutes />
      </MemoryRouter>
    );
    const panel = await screen.findByRole("region", { name: "Import cards" });

    expect(within(header(panel)).getByRole("heading", { level: 1, name: "Import cards" })).toBeTruthy();
    expect(headerButtons(panel)).toEqual(["Cancel", "Preview import"]);
    expect(document.querySelector(".psl-viewer-window-header")).toBeNull();
    expect(onDesktop(panel, "height")).toBe("100dvh");
    expect(onPhoneScreen(panel, "height")).toBe("100dvh");
    // A short, wide window too, so a long list scrolls under the buttons and never takes them away.
    expect(cascadedValue(panel, "height", undefined, { height: 450, width: 900 })).toBe("100dvh");
    expect(onDesktop(panel.querySelector(".psl-import-body"), "overflow-y")).toBe("auto");
    expect(onDesktop(document.querySelector("main"), "padding")).toBe("0");
    expect(headingProblems()).toEqual([]);
  });

  it("starts on the step's heading, so Enter can't close the window it opened in", () => {
    const dialog = renderWizard();
    expect(document.activeElement).toBe(within(dialog).getByRole("heading", { name: "Choose a source and destination" }));
  });

  it("draws the two sources as tabs over real radios", async () => {
    const user = userEvent.setup();
    const dialog = renderWizard();
    const tabs = within(dialog).getByRole("radiogroup", { name: "Source" }).querySelector(".psl-import-tabs");
    const tab = (name: string) => within(dialog).getByRole("radio", { name }).closest("label") as HTMLElement;

    expect((within(dialog).getByRole("radio", { name: "Paste text" }) as HTMLInputElement).checked).toBe(true);
    expect(tabs?.contains(tab("Paste text"))).toBe(true);
    expect(onDesktop(tabs, "background")).toBe("var(--field-bg)");
    expect(onDesktop(tabs, "padding")).toBe("0.1875rem");
    expect(onDesktop(tab("Paste text"), "box-shadow")).toBe("inset 0 0 0 1px var(--accent-gold)");
    expect(onDesktop(tab("Paste text"), "height")).toBe("1.875rem");
    expect(onDesktop(tab("Upload a file"), "box-shadow")).toBeUndefined();
    // The radio is unseen but still takes the keyboard, and its tab shows the focus.
    expect(onDesktop(within(dialog).getByRole("radio", { name: "Paste text" }), "opacity")).toBe("0");
    expect(onPhoneScreen(tab("Paste text"), "flex")).toBe("1");

    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    expect(onDesktop(tab("Upload a file"), "box-shadow")).toBe("inset 0 0 0 1px var(--accent-gold)");
    expect(onDesktop(tab("Paste text"), "box-shadow")).toBeUndefined();
  });

  it("draws each destination as a card with a hint, beside the source and gold once picked", async () => {
    const user = userEvent.setup();
    const dialog = renderWizard();
    const destinations = within(dialog).getByRole("radiogroup", { name: "Destination" });
    const hints = within(destinations).getAllByRole("radio").map((radio) => {
      const hint = document.getElementById(radio.getAttribute("aria-describedby") ?? "");
      return [(radio as HTMLInputElement).labels?.[0]?.textContent, hint?.textContent];
    });
    expect(hints).toEqual([
      ["My Vault", "Adds the copies to the cards already in My Vault."],
      ["New Profile Deck", "Creates a new deck. Only mainboard and commander rows go in."]
    ]);

    const side = destinations.closest(".psl-import-side");
    expect(onDesktop(side?.parentElement, "grid-template-columns")).toBe("minmax(0, 1fr) 17.5rem");
    expect(onPhoneScreen(side?.parentElement, "grid-template-columns")).toBe("minmax(0, 1fr)");
    const card = (name: string) => within(destinations).getByRole("radio", { name }).closest(".psl-import-option");
    expect(onDesktop(card("My Vault"), "background")).toBe("var(--field-bg)");
    // The radio sits above the name's card-wide click area, so a pointer on it reaches it.
    const radio = within(destinations).getByRole("radio", { name: "My Vault" });
    expect(onDesktop(radio, "position")).toBe("relative");
    expect(onDesktop(radio, "z-index")).toBe("1");
    await user.click(within(destinations).getByRole("radio", { name: "My Vault" }));
    expect(onDesktop(card("My Vault"), "background")).toBe("var(--psl-chip-done-bg)");
    expect(onDesktop(card("My Vault"), "border-color")).toBe("var(--accent-gold)");
    expect(onDesktop(card("New Profile Deck"), "background")).toBe("var(--field-bg)");
  });

  it("asks for a file with a small button in the drop box, and swaps the types line for a wrong file's error", async () => {
    const user = userEvent.setup({ applyAccept: false });
    const dialog = renderWizard();
    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    const input = within(dialog).getByLabelText("Choose a file") as HTMLInputElement;

    expect(input.closest("label")?.className).toContain("button is-small");
    expect(onDesktop(input, "opacity")).toBe("0");
    expect(document.getElementById(input.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "Supported files: .txt, .csv, .tsv, .xlsx"
    );
    await user.upload(input, new File(["x"], "binder.xls"));
    const alert = within(dialog).getByRole("alert");
    expect(alert.textContent).toBe("binder.xls is not a supported file. Choose a .txt, .csv, .tsv, or .xlsx file.");
    expect(within(dialog).getByLabelText("Choose a file").getAttribute("aria-describedby")).toBe(alert.id);
    expect(within(dialog).queryByText(/^Supported files/)).toBeNull();
  });

  it("sums the file up beside the worksheets: source, format and destination", async () => {
    const user = userEvent.setup();
    const { dialog } = await openWorksheetStep(user, [worksheetRequiredResponse([{ index: 0, name: "Pulls" }, { index: 1, name: "Trades" }])]);

    expect(within(dialog).getByRole("heading", { name: "Summary" }).closest(".psl-import-side")).toBeTruthy();
    expect(summaryPairs(dialog)).toEqual([
      ["Source", "book.xlsx"],
      ["Format", "XLSX"],
      ["Destination", "My Vault"]
    ]);
    const sheet = within(dialog).getByRole("radio", { name: "Pulls" });
    await user.click(sheet);
    expect(onDesktop(sheet.closest("label"), "background")).toBe("var(--psl-chip-done-bg)");
  });

  it("leads each filter with its status symbol, in the words the rows use", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, MIXED_PREVIEW);

    expect(filterButtons(dialog).map((button) => button.textContent)).toEqual([
      "All (6)",
      "✓Exact (1)",
      "~Inferred (1)",
      "⚠Needs review (1)",
      "✕Not found (1)",
      "⊘Excluded (1)",
      "✕Unreadable (1)"
    ]);
    const filters = within(dialog).getByRole("group", { name: "Filter rows by status" });
    expect(onDesktop(filters, "flex-wrap")).toBe("wrap");
    // One row that scrolls sideways on a phone.
    expect(onPhoneScreen(filters, "flex-wrap")).toBe("nowrap");
    expect(onPhoneScreen(filters, "overflow-x")).toBe("auto");
    expect(onDesktop(filterButton(dialog, "All (6)"), "box-shadow")).toBe("inset 0 0 0 1px var(--accent-gold)");
    expect(onDesktop(filterButton(dialog, "Exact (1)"), "box-shadow")).toBeUndefined();
  });

  it("sums the preview up in a side column, without a Provider line or an Unsupported section count", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(
      user,
      previewOf({ exact: 2, unsupported: 1 }, { filename: "data-vault.csv", provider_hint: "Moxfield", source_format: "csv" })
    );
    const side = within(dialog).getByRole("heading", { name: "Summary" }).closest(".psl-import-side") as HTMLElement;

    expect(summaryPairs(side)).toEqual([
      ["Source", "data-vault.csv"],
      ["Format", "CSV"],
      ["Destination", "My Vault"],
      ["Total rows", "3"],
      ["✓ Exact", "2"],
      ["~ Inferred", "0"],
      ["⚠ Needs review", "0"],
      ["✕ Not found", "0"],
      ["✕ Unreadable", "0"]
    ]);
    expect(dialog.textContent).not.toContain("Moxfield");
    expect(onDesktop(side.parentElement, "grid-template-columns")).toBe("minmax(0, 1fr) 17.5rem");
  });

  it("shrinks the summary to one line on a phone", async () => {
    onPhone();
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, previewOf({ exact: 9 }, { filename: "data-vault.csv", source_format: "csv" }));
    expect(within(dialog).getByText("data-vault.csv · CSV · My Vault · 9 rows")).toBeTruthy();
    expect(within(dialog).queryByRole("heading", { name: "Summary" })).toBeNull();
    expect(summaryPairs(dialog)).toEqual([]);
  });

  it("breaks a long file name in that line, so the step never scrolls sideways", async () => {
    onPhone();
    const user = userEvent.setup();
    const filename = `${"a".repeat(100)}.csv`;
    const { dialog } = await openReviewStep(user, previewOf({ exact: 1 }, { filename, source_format: "csv" }));
    const line = within(dialog).getByText(`${filename} · CSV · My Vault · 1 row`);
    expect(onPhoneScreen(line, "overflow-wrap")).toBe("anywhere");
  });

  it("names pasted text once in a phone's summary line", async () => {
    onPhone();
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, previewOf({ exact: 1 }));
    expect(within(dialog).getByText("Pasted text · My Vault · 1 row")).toBeTruthy();
  });

  it("stripes exactly the rows that block Continue", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, MIXED_PREVIEW);

    // The Vault takes no suggested printing on trust, so the inferred row blocks too.
    expect(stripedLines(dialog)).toEqual(["2", "3", "4", "6"]);
    expect(readinessText(dialog)).toContain("4 rows to resolve");
    const row = tableRowOf(includeBox(dialog, "line 6")) as HTMLTableRowElement;
    expect(onDesktop(row.cells[0], "box-shadow")).toBe("inset 3px 0 0 #d9a441");
    expect(onDesktop(row.cells[1], "background")).toBe("rgba(217, 164, 65, 0.07)");
    expect(onDesktop(row.cells[1], "box-shadow")).toBeUndefined();

    await user.selectOptions(printingSelect(dialog, "Forest, line 3"), BETA_FOREST);
    expect(stripedLines(dialog)).toEqual(["2", "4", "6"]);
    await user.click(namedButton(dialog, "Import resolved rows only"));
    expect(stripedLines(dialog)).toEqual([]);
    expect(readinessText(dialog)).toContain("Ready:");
    await user.click(includeBox(dialog, "line 6"));
    expect(stripedLines(dialog)).toEqual(["6"]);
  });

  it("turns the readiness line green once the rows can go in", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, VAULT_READY_PREVIEW);
    const strip = () => within(dialog).getByText(/^(Ready|Not ready):/).closest(".psl-import-ready");

    expect(onDesktop(strip(), "background")).toBe("var(--psl-chip-gold-bg)");
    expect(strip()?.contains(namedButton(dialog, "Import resolved rows only"))).toBe(true);
    await user.click(namedButton(dialog, "Import resolved rows only"));
    expect(onDesktop(strip(), "background")).toBe("var(--psl-green-soft)");
  });

  it("draws one card per row on a phone, with the table's controls and nothing twice", async () => {
    onPhone();
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, MIXED_PREVIEW);
    expect(within(dialog).queryByRole("table")).toBeNull();
    const cards = within(within(dialog).getByRole("list", { name: "Preview rows" })).getAllByRole("listitem");
    const lines = (card: HTMLElement) =>
      Array.from(card.querySelectorAll<HTMLElement>(":scope > div"), (line) => visibleText(line)?.trim());

    expect(cards.map(lines)).toEqual([
      ["4 × Lightning Bolt", "Line 1 · mainboard · ✓ Exact", "Magic 2010 (M10) #146"],
      ["2 × Counterspell", "Line 2 · ~ Inferred", "Suggested by PSL"],
      ["1 × Forest", "Line 3 · mainboard · ⚠ Needs review", "12 printings match"],
      ["1 × 1 ??? (ZZZ) 999", "Line 4 · ✕ Not found", "No card matches this row."],
      ["1 × Sol Ring Excluded", "Line 5 · maybeboard · ⊘ Unsupported section", "Maybeboard cards are not imported."],
      ["Line 6 · ✕ Unreadable", "Line 6 has no valid quantity."]
    ]);
    expect(cards.map((card) => card.className.includes("psl-import-row-blocking"))).toEqual([false, true, true, true, false, true]);
    expect(onPhoneScreen(cards[1], "box-shadow")).toBe("inset 3px 0 0 #d9a441");

    // Every line under the name is small, also on a card with no name; its status keeps its color unless it is excluded.
    const firstLine = (card?: HTMLElement) => card?.querySelector(":scope > div");
    const status = (card?: HTMLElement) => card?.querySelector(".psl-import-status");
    expect(onPhoneScreen(firstLine(cards[0]), "font-size")).toBeUndefined();
    expect(onPhoneScreen(firstLine(cards[5]), "font-size")).toBe("0.75rem");
    expect(onPhoneScreen(status(cards[3]), "color")).toBe("var(--danger-text)");
    expect(onPhoneScreen(status(cards[4]), "color")).toBe("inherit");
    expect(onPhoneScreen(printingSelect(dialog, "Forest, line 3"), "width")).toBe("100%");

    // Include keeps a 44px target, and the choices work as they do in the table.
    const box = includeBox(dialog, "Forest, line 3");
    expect(onPhoneScreen(box.parentElement, ["min-inline-size", "width"])).toBe("2.75rem");
    await user.selectOptions(printingSelect(dialog, "Forest, line 3"), BETA_FOREST);
    expect(within(cards[2] as HTMLElement).getByText("Chosen by you")).toBeTruthy();
    await user.click(box);
    expect(within(cards[2] as HTMLElement).getByText("Excluded")).toBeTruthy();
  });

  it("says what was added under the Vault's result heading, where the toast can't fade it", async () => {
    const user = userEvent.setup();
    const { dialog } = await openVaultConfirmation(user, { commits: [() => jsonResponse(profileVaultEnvelope())] });
    await user.click(namedButton(dialog, "Add to My Vault"));

    const heading = await within(dialog).findByRole("heading", { name: "Added to My Vault" });
    expect(heading.nextElementSibling?.textContent).toBe("Added 2 rows, 7 cards in total, to My Vault.");
  });

  it("says what was created under the deck's result heading", async () => {
    const user = userEvent.setup();
    const { dialog } = await openDeckConfirmation(user, {
      commits: [() => jsonResponse(profileDeckEnvelope({ cardCount: 5, deckId: "deck-9", name: "Burn" }), { status: 201 })]
    });
    await user.click(namedButton(dialog, "Create Profile Deck"));

    const heading = await within(dialog).findByRole("heading", { name: "Profile Deck created" });
    expect(heading.nextElementSibling?.textContent).toBe("Created Burn with 5 cards.");
  });

  it("shows a refused import in the red alert, and a warning in the gold one", async () => {
    const user = userEvent.setup();
    const { dialog } = await openVaultConfirmation(user, {
      commits: [() => jsonResponse({ error: { code: "import_printing_not_found", message: "Gone." } }, { status: 422 })]
    });
    const warning = within(dialog).getByText("1 row will not be imported.").closest(".notification");
    expect(onDesktop(warning, "background")).toBe("var(--psl-chip-gold-bg)");
    expect(onDesktop(warning, "padding")).toBe("0.5625rem 0.75rem");
    await user.click(namedButton(dialog, "Add to My Vault"));
    const alert = await within(dialog).findByRole("alert");
    expect(onDesktop(alert, "background")).toBe("var(--psl-red-soft)");
    expect(onDesktop(alert, "color")).toBe("var(--psl-error-text)");
  });

  it("draws the source step's parts at the mockup's sizes", async () => {
    const user = userEvent.setup();
    const dialog = renderWizard();
    const list = within(dialog).getByRole("textbox", { name: "Card list" });
    const label = dialog.querySelector('label[for="import-text"]');
    const help = within(dialog).getByText(/^Paste one card per line/);

    expect(onDesktop(dialog.querySelector(".psl-import-main"), "padding")).toBe("1rem 1.125rem 1.125rem");
    expect(onDesktop(dialog.querySelector("h3"), "font-size")).toBe("0.9375rem");
    expect(onDesktop(dialog.querySelector("h3"), "font-weight")).toBe("400");
    expect(onDesktop(label, ["margin", "margin-bottom"])).toBe("0 0 0.375rem");
    expect(onDesktop(label, "font-weight")).toBe("400");
    expect(onDesktop(label, "color")).toBe("var(--text-secondary)");
    expect(onDesktop(list, "min-height")).toBe("15.625rem");
    expect(onPhoneScreen(list, "min-height")).toBe("10.625rem");
    expect(onDesktop(list, "padding")).toBe("0.625rem 0.75rem");
    expect(onDesktop(list, "border-color", [":focus"])).toBe("var(--accent-gold)");
    expect(onDesktop(help, ["margin", "margin-top"])).toBe("0.375rem 0 0");
    expect(onDesktop(help, "font-size")).toBe("0.78125rem");

    await user.click(within(dialog).getByRole("radio", { name: "Upload a file" }));
    const zone = within(dialog).getByRole("group", { name: "File upload" });
    expect(onDesktop(zone, "border")).toBe("1.5px dashed var(--border-color-strong)");
    expect(onDesktop(zone, "padding")).toBe("1.125rem 0.875rem");
    await user.upload(within(dialog).getByLabelText("Choose a file"), new File(["1 Bolt"], "list.txt"));
    const chip = within(dialog).getByText("Selected file: list.txt").parentElement;
    expect(onDesktop(chip, "padding")).toBe("0.5625rem 0.75rem");
    expect(namedButton(dialog, "Remove file").className).toBe("button is-small");
    expect(onDesktop(namedButton(dialog, "Remove file"), "margin-left")).toBe("auto");
  });

  it("draws the review's parts at the mockup's sizes", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, MIXED_PREVIEW);
    const row = tableRowOf(includeBox(dialog, "Forest, line 3")) as HTMLTableRowElement;
    const select = printingSelect(row, "Forest, line 3");
    const reason = within(dialog).getByText("No card matches this row.");

    expect(onDesktop(row.cells[0], "padding")).toBe("0.375rem");
    expect(onDesktop(row.cells[0], "border-bottom")).toBe("1px solid rgba(201, 163, 95, 0.08)");
    expect(onDesktop(row.cells[0], "white-space")).toBe("nowrap");
    expect(onDesktop(reason, "white-space")).toBe("normal");
    expect(onDesktop(select, "max-width")).toBe("18.125rem");
    expect(onDesktop(select, ["min-block-size", "height"])).toBe("1.875rem");
    // A long printing ends in "…", and letters such as "g" keep their tails in the 30px box.
    expect(onDesktop(select, "text-overflow")).toBe("ellipsis");
    expect(onDesktop(select, ["padding-top", "padding-block", "padding"])).toBe("0");
    expect(onDesktop(within(row).getByText("12 printings match"), "font-size")).toBe("0.75rem");
    expect(onDesktop(dialog.querySelector(".psl-import-status-exact"), "color")).toBe("var(--psl-import-exact-text)");
    expect(onDesktop(dialog.querySelector(".psl-import-status-inferred"), "color")).toBe("var(--psl-import-inferred-text)");
    expect(onDesktop(row.querySelector(".psl-import-status"), "font-size")).toBe("0.78125rem");
    expect(onDesktop(row.closest(".table-container"), ["margin", "margin-bottom"])).toBe("0");
    expect(onDesktop(dialog.querySelector(".psl-import-summary dd"), "font-weight")).toBe("500");
    expect(onDesktop(dialog.querySelector(".psl-import-counts dd"), "font-weight")).toBe("600");
  });

  it("keeps its messages as bright in the Vault page's pop-up as in the window", async () => {
    const user = userEvent.setup();
    const { dialog } = await openVaultConfirmation(user);
    dialog.parentElement?.classList.add("psl-page-section");

    expect(onDesktop(within(dialog).getByText("1 row will not be imported."), "color")).toBe("inherit");
  });

  it("gives each step its own buttons, so none of them fades from the last step's color", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, VAULT_READY_PREVIEW);
    await user.click(namedButton(dialog, "Import resolved rows only"));
    const close = namedButton(dialog, "Close");
    await continueToConfirmation(user, dialog, VAULT_CONFIRM_HEADING);

    expect(close.isConnected).toBe(false);
  });

  it("ignores the second click of a double-click on Continue, which lands on the import button", async () => {
    const user = userEvent.setup();
    const { dialog, fetchMock } = await openVaultConfirmation(user, { commits: [() => jsonResponse(profileVaultEnvelope())] });
    const add = namedButton(dialog, "Add to My Vault");

    fireEvent.click(add, { detail: 2 });
    expect(commitCalls(fetchMock)).toHaveLength(0);
    fireEvent.click(add, { detail: 1 });
    expect(commitCalls(fetchMock)).toHaveLength(1);
    expect(await within(dialog).findByRole("heading", { name: "Added to My Vault" })).toBeTruthy();
  });

  it("dims a step that is frozen while it previews", async () => {
    const user = userEvent.setup();
    mockPreviewFetch(() => new Promise<Response>(() => undefined));
    const dialog = renderWizard();
    await user.type(within(dialog).getByRole("textbox", { name: "Card list" }), "4 Lightning Bolt");
    await user.click(within(dialog).getByRole("radio", { name: "My Vault" }));
    const list = within(dialog).getByRole("textbox", { name: "Card list" });
    expect(onDesktop(list.parentElement, "opacity")).toBeUndefined();
    await user.click(previewButton(dialog));

    expect(onDesktop(list.parentElement, "opacity")).toBe("0.85");
    expect(onDesktop(list, ["background-color", "background"])).toBe("var(--field-bg)");
    expect(onDesktop(list, "color")).toBe("var(--text-primary)");
    expect(onDesktop(dialog.querySelector(".psl-import-option"), "opacity")).toBe("0.85");
  });

  it("never dims the alert over a confirmation frozen for good", async () => {
    const user = userEvent.setup();
    const { dialog } = await openVaultConfirmation(user, { commits: [() => Promise.reject(new TypeError("offline"))] });
    await user.click(namedButton(dialog, "Add to My Vault"));
    const alert = await within(dialog).findByRole("alert");

    expect(onDesktop(dialog.querySelector("dl"), "opacity")).toBe("0.85");
    expect(onDesktop(alert, "opacity")).toBeUndefined();
  });

  it("lays the confirmation out in the mockup's two pairs a line, one on a phone, with the deck fields side by side", async () => {
    const user = userEvent.setup();
    const { dialog } = await openDeckConfirmation(user);
    const facts = dialog.querySelector("dl");
    const fields = within(dialog).getByRole("textbox", { name: "Deck name" }).closest(".psl-import-deck-fields");

    expect(onDesktop(facts, "grid-template-columns")).toBe("auto minmax(0, 1fr) auto minmax(0, 1fr)");
    expect(onPhoneScreen(facts, "grid-template-columns")).toBe("auto minmax(0, 1fr)");
    expect(onDesktop(fields, "grid-template-columns")).toBe("minmax(0, 1fr) 7.5rem");
    expect(onPhoneScreen(fields, "grid-template-columns")).toBe("minmax(0, 1fr)");
  });
});

describe("Ambiguous rows with and without printings to choose from (#793)", () => {
  // What the server sends with no candidates (backend/app/modules/imports/resolution.py).
  const NO_CANDIDATES = [
    { code: "import_ambiguous_printing", message: "More than one PSL printing has this set code and collector number." },
    {
      code: "import_conflicting_identifiers",
      message: "The Scryfall ID and the set code and collector number name different printings."
    }
  ];
  const preview = (row: Record<string, unknown>) =>
    previewEnvelope({
      total_rows: 2,
      counts: { ...NO_COUNTS, exact: 1, ambiguous: 1 },
      rows: [previewRow(1, "exact", { printing: BOLT }), row],
      candidate_sets: MIXED_CANDIDATE_SETS
    });

  it.each(NO_CANDIDATES)("shows the server's message and no picker when there is nothing to choose from: $code", async (issue) => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, preview(previewRow(2, "ambiguous", { card_name: "Forest", issue })));
    const row = tableRowOf(includeBox(dialog, "Forest, line 2"));

    expect(within(row).getByText(issue.message)).toBeTruthy();
    expect(dialog.textContent).not.toContain("0 printings match");
    expect(within(row).queryByRole("combobox")).toBeNull();
  });

  it.each(NO_CANDIDATES)("lets that row only be excluded, and blocks Continue until it is: $code", async (issue) => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(user, preview(previewRow(2, "ambiguous", { card_name: "Forest", issue })));

    expect(stripedLines(dialog)).toEqual(["2"]);
    expect(continueButton(dialog).disabled).toBe(true);
    await user.click(includeBox(dialog, "Forest, line 2"));
    expect(continueButton(dialog).disabled).toBe(false);
  });

  it("keeps the count and the picker when there are printings, even beside a server message", async () => {
    const user = userEvent.setup();
    const { dialog } = await openReviewStep(
      user,
      preview(
        previewRow(2, "ambiguous", {
          card_name: "Forest",
          candidate_count: 2,
          candidate_set: 1,
          issue: { code: "import_ambiguous_card_name", message: "More than one PSL printing has this card name." }
        })
      )
    );
    const row = tableRowOf(includeBox(dialog, "Forest, line 2"));

    expect(within(row).getByText("2 printings match")).toBeTruthy();
    expect(within(row).queryByText("More than one PSL printing has this card name.")).toBeNull();
    expect(printingSelect(row, "Forest, line 2").value).toBe("");
  });
});

// Freezes every nested object and array, so any write to it throws in strict-mode modules.
function deepFreeze<Value>(value: Value): Value {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

// The review step with its row states held the way the wizard holds them.
function ReviewWithRowStates({ preview }: { preview: ImportPreview }) {
  const [rowStates, setRowStates] = useState(() => initialRowStates(preview));
  return (
    <ImportPreviewReview
      destinationLabel="My Vault"
      headingRef={createRef()}
      onRowStatesChange={setRowStates}
      preview={preview}
      rowStates={rowStates}
    />
  );
}

describe("Import preview review data", () => {
  it("never changes the preview while filtering, paging, choosing printings and excluding rows", async () => {
    // Every status with its printing, candidates, issue and metadata, over more than one page.
    const rows = Array.from({ length: 120 }, (_, index) => ({
      ...MIXED_ROWS[index % MIXED_ROWS.length],
      line_number: index + 1,
      source_metadata: { Set: "M10" }
    }));
    mockPreviewFetch(() =>
      jsonResponse(
        previewEnvelope({
          total_rows: 120,
          counts: { exact: 20, inferred: 20, ambiguous: 20, unresolved: 20, unsupported: 20, parse_error: 20 },
          rows,
          candidate_sets: MIXED_CANDIDATE_SETS
        })
      )
    );
    // Decoding builds new objects, so freeze the decoded preview the component receives, not the mocked JSON.
    const preview = deepFreeze(await previewImportText("profile_vault", "4 Lightning Bolt"));
    const before = structuredClone(preview);
    // React reports an error thrown in a click handler to the window, not to user.click.
    const errors: unknown[] = [];
    const recordError = (event: ErrorEvent) => errors.push(event.error);
    window.addEventListener("error", recordError);
    const user = userEvent.setup();
    const { container } = render(<ReviewWithRowStates preview={preview} />);

    await user.selectOptions(printingSelect(container, "Forest, line 3"), BETA_FOREST);
    await user.selectOptions(printingSelect(container, "Counterspell, line 2"), BETA_COUNTERSPELL);
    await user.click(includeBox(container, "Lightning Bolt, line 1"));
    await user.click(within(container).getByRole("button", { name: "Next" }));
    expect(lineNumbers(container)[0]).toBe("101");
    await user.click(within(container).getByRole("button", { name: "Import resolved rows only" }));
    await user.click(within(container).getByRole("button", { name: "Previous" }));
    // Paging keeps each row's state.
    expect(includeBox(container, "Lightning Bolt, line 1").checked).toBe(false);
    expect(selectedPrinting(printingSelect(container, "Forest, line 3"))).toBe(BETA_FOREST);
    await user.click(includeBox(container, "Lightning Bolt, line 1"));
    for (const button of filterButtons(container)) {
      await user.click(button);
    }
    await user.click(filterButton(container, "All (120)"));

    window.removeEventListener("error", recordError);
    expect(errors).toEqual([]);
    expect(lineNumbers(container)).toHaveLength(100);
    expect(preview).toEqual(before);
  });
});
