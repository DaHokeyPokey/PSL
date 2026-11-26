import { describe, expect, it, vi, type Mock } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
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
    expect(within(dialog).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Main", "Sideboard"]);
    await user.tab();
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Back" }));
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
