import { describe, expect, it, vi, type Mock } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ImportWizardDialog } from "../../src/features/vault/ImportWizardDialog";
import {
  jsonResponse,
  normalizedAppStyles,
  openSourceFromHome,
  renderSeasonVaultRoute,
  renderVaultRoute,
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

function renderWizard() {
  render(
    <>
      <ImportWizardDialog onClose={vi.fn()} />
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
    await user.click(screen.getByRole("button", { name: "Open left Season Pool" }));

    expect(screen.getByRole("region", { name: "Season Pool" })).toBeTruthy();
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

    expect(await within(dialog).findByRole("heading", { name: "Preview ready" })).toBeTruthy();
    expect(within(dialog).getByText("3 rows found.")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/imports/preview",
      expect.objectContaining({
        body: JSON.stringify({ destination: "profile_vault", text: "4 Lightning Bolt" }),
        method: "POST"
      })
    );
    expectNoCommitRequest(fetchMock);

    // Tab order follows the page from the focused step heading: forward to Back, back to the header close.
    const readyHeading = within(dialog).getByRole("heading", { name: "Preview ready" });
    expect(document.activeElement).toBe(readyHeading);
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Back" }));
    readyHeading.focus();
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close import" }));

    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    expect((within(dialog).getByRole("textbox", { name: "Card list" }) as HTMLTextAreaElement).value).toBe(
      "4 Lightning Bolt"
    );
    expect((within(dialog).getByRole("radio", { name: "My Vault" }) as HTMLInputElement).checked).toBe(true);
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

    await within(dialog).findByRole("heading", { name: "Preview ready" });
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

    await within(dialog).findByRole("heading", { name: "Preview ready" });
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
    expect(document.activeElement).toBe(previewButton(dialog));
    dialog.focus();
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close import" }));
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
    expect(within(dialog).queryByRole("heading", { name: "Preview ready" })).toBeNull();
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

  it("keeps the import dialog scrollable inside small mobile viewports", () => {
    expect(normalizedAppStyles).toMatch(
      /\.psl-vault-modal:has\(\.psl-import-wizard\) \{\n {2}max-height: calc\(100dvh - 2rem\);\n {2}overflow-y: auto;/
    );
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
    const user = userEvent.setup();
    const { dialog, fetchMock, file } = await openWorksheetStep(user, [
      worksheetRequiredResponse(sheets),
      jsonResponse(previewEnvelope({ filename: "book.xlsx", source_format: "xlsx", selected_worksheet: 5, total_rows: 7 })),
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

    const ready = await within(dialog).findByRole("heading", { name: "Preview ready" });
    expect(document.activeElement).toBe(ready);
    expect(within(dialog).getByText("7 rows found.")).toBeTruthy();
    expect(requestUrls(fetchMock)).toEqual([BOOK_URL, `${BOOK_URL}&worksheet=5`]);
    expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(file);

    // Back from the result resets the choice, so the next source preview asks for a worksheet again.
    await user.click(within(dialog).getByRole("button", { name: "Back" }));
    await user.click(previewButton(dialog));
    await within(dialog).findByRole("heading", { name: "Choose a worksheet" });
    expect(requestUrls(fetchMock)).toEqual([BOOK_URL, `${BOOK_URL}&worksheet=5`, BOOK_URL]);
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

    await within(dialog).findByRole("heading", { name: "Preview ready" });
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
    await within(dialog).findByRole("heading", { name: "Preview ready" });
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
    await within(dialog).findByRole("heading", { name: "Preview ready" });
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
