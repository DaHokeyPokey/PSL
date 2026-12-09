import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExportTarget } from "../../src/api/imports";
import { ExportDialog } from "../../src/features/vault/ExportDialog";
import { withNodeBlob } from "../nodeBlob";

const originalFetch = globalThis.fetch;
const DECK: ExportTarget = { kind: "profile-deck", deckId: "deck-1" };
const VAULT: ExportTarget = { kind: "profile-vault" };

function fileResponse(body: string, filename: string): Response {
  return new Response(body, {
    headers: { "Content-Disposition": `attachment; filename="${filename}"`, "Content-Type": "text/plain; charset=utf-8" }
  });
}

function requestPath(fetchMock: ReturnType<typeof vi.fn>, call = 0): string {
  return String(fetchMock.mock.calls[call]?.[0]);
}

let downloads: HTMLAnchorElement[];
let addedBlobText = false;

beforeEach(() => {
  downloads = [];
  // jsdom's Blob has no text(), which every browser has; read it as browsers would. Node's Blob,
  // which fetch returns on Node 22, has its own.
  addedBlobText = !("text" in Blob.prototype);
  if (addedBlobText) {
    Object.defineProperty(Blob.prototype, "text", {
      configurable: true,
      value(this: Blob) {
        return new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsText(this);
        });
      }
    });
  }
  // jsdom has no object URLs and does not follow links.
  URL.createObjectURL = vi.fn(() => "blob:psl-export");
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push(this);
  });
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
  if (addedBlobText) {
    Reflect.deleteProperty(Blob.prototype, "text");
  }
});

describe("Export dialog (#274)", () => {
  it("offers the four formats, with Copy only for a deck's site formats", () => {
    const { unmount } = render(<ExportDialog name="Burn" onClose={vi.fn()} target={DECK} />);

    const dialog = screen.getByRole("dialog", { name: "Export Burn" });
    for (const format of ["CSV", "Excel", "Moxfield", "Archidekt"]) {
      expect(within(dialog).getByRole("button", { name: `Download ${format}` })).toBeTruthy();
    }
    expect(within(dialog).getByRole("button", { name: "Copy Moxfield" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Copy Archidekt" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Copy CSV" })).toBeNull();
    unmount();

    render(<ExportDialog name="Vault" onClose={vi.fn()} target={VAULT} />);

    const vaultDialog = screen.getByRole("dialog", { name: "Export Vault" });
    expect(within(vaultDialog).getAllByRole("button", { name: /^Download / })).toHaveLength(4);
    expect(within(vaultDialog).queryByRole("button", { name: /^Copy / })).toBeNull();
  });

  it("exports a Collection like the Vault: collection files and no deck list to copy (#283)", () => {
    render(<ExportDialog asCollection name="Core Set" onClose={vi.fn()} target={DECK} />);

    const dialog = screen.getByRole("dialog", { name: "Export Core Set" });
    expect(within(dialog).getAllByRole("button", { name: /^Download / })).toHaveLength(4);
    expect(within(dialog).queryByRole("button", { name: /^Copy / })).toBeNull();
    expect(within(dialog).getByText("A collection file for Moxfield's import.")).toBeTruthy();
  });

  it.each([
    ["this runtime's Blob", (response: Response) => response],
    ["Node's Blob", (response: Response) => withNodeBlob(response, "workbook")]
  ])("downloads the chosen format through the API under the server's filename (%s)", async (_, blobKind) => {
    const fetchMock = vi.fn(async () => blobKind(fileResponse("workbook", "burn.xlsx")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    render(<ExportDialog name="Burn" onClose={vi.fn()} target={DECK} />);

    await user.click(screen.getByRole("button", { name: "Download Excel" }));

    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Downloaded burn.xlsx.");
    expect(requestPath(fetchMock)).toBe("/api/v1/profile/me/decks/deck-1/download?format=xlsx");
    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.download).toBe("burn.xlsx");
    expect(downloads[0]?.href).toBe("blob:psl-export");
    // By shape, not class: which Blob class arrives depends on the Node version.
    expect(vi.mocked(URL.createObjectURL).mock.calls[0]?.[0]).toMatchObject({ size: "workbook".length });
  });

  it.each([
    ["this runtime's Blob", (response: Response) => response],
    ["Node's Blob", (response: Response) => withNodeBlob(response, "4 Lightning Bolt (MST) 1\n")]
  ])("copies a deck's site text to the clipboard (%s)", async (_, blobKind) => {
    const text = "4 Lightning Bolt (MST) 1\n";
    const fetchMock = vi.fn(async () => blobKind(fileResponse(text, "burn-moxfield.txt")));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const user = userEvent.setup();
    render(<ExportDialog name="Burn" onClose={vi.fn()} target={DECK} />);

    await user.click(screen.getByRole("button", { name: "Copy Moxfield" }));

    expect(await screen.findByRole("status")).toHaveProperty("textContent", "Copied the Moxfield deck list.");
    expect(requestPath(fetchMock)).toBe("/api/v1/profile/me/decks/deck-1/download?format=moxfield");
    expect(await navigator.clipboard.readText()).toBe(text);
    expect(downloads).toHaveLength(0);
  });

  it("shows the server's message and stays open when an export is refused", async () => {
    const message = "Too many exports. Wait a minute and try again.";
    globalThis.fetch = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: "export_rate_limit_exceeded", message } }), {
        headers: { "Content-Type": "application/json" },
        status: 429
      })
    ) as unknown as typeof fetch;
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ExportDialog name="Vault" onClose={onClose} target={VAULT} />);

    await user.click(screen.getByRole("button", { name: "Download CSV" }));

    expect(await screen.findByRole("alert")).toHaveProperty("textContent", message);
    expect(screen.getByRole("dialog", { name: "Export Vault" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    expect(downloads).toHaveLength(0);
  });

  it("says what the export leaves out and closes from its Close button", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ExportDialog
        name="Burn"
        note="Your unsaved changes to Burn are not included. Save first to include them."
        onClose={onClose}
        target={DECK}
      />
    );

    expect(screen.getByText("Your unsaved changes to Burn are not included. Save first to include them.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
