import { useId, useState } from "react";

import { ApiClientError } from "../../api/client";
import { downloadExport, type ExportFormat, type ExportTarget } from "../../api/imports";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";

export interface ExportDialogProps {
  /** A Collection (#283) exports as Vault rows, so it reads like the Vault's export. */
  asCollection?: boolean;
  /** Shown in the title: "Export <name>". */
  name: string;
  /** What the export leaves out, such as unsaved changes; empty for nothing. */
  note?: string;
  onClose: () => void;
  target: ExportTarget;
}

interface FormatChoice {
  format: ExportFormat;
  label: string;
  collection: string;
  deck: string;
}

const FORMATS: FormatChoice[] = [
  {
    format: "csv",
    label: "CSV",
    collection: "A spreadsheet file PSL can import again.",
    deck: "A spreadsheet file PSL can import again."
  },
  { format: "xlsx", label: "Excel", collection: "An Excel workbook.", deck: "An Excel workbook." },
  {
    format: "moxfield",
    label: "Moxfield",
    collection: "A collection file for Moxfield's import.",
    deck: "A deck list for Moxfield's import."
  },
  {
    format: "archidekt",
    label: "Archidekt",
    collection: "A collection file for Archidekt's import.",
    deck: "A deck list for Archidekt's import."
  }
];

type Outcome = { kind: "done" | "error"; message: string };

// The four export formats for the player's own Vault, Season Pool or deck (#274). Files come
// from the server; a deck's site formats can also be copied as text to paste into the site.
export function ExportDialog({ asCollection = false, name, note = "", onClose, target }: ExportDialogProps) {
  const headingId = useId();
  const [isPending, setIsPending] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const isDeck = !asCollection && (target.kind === "profile-deck" || target.kind === "season-deck");

  async function run(choice: FormatChoice, copy: boolean) {
    setIsPending(true);
    setOutcome(null);
    try {
      const file = await downloadExport(target, choice.format);
      if (copy) {
        await copyText(await file.blob.text());
        setOutcome({ kind: "done", message: `Copied the ${choice.label} deck list.` });
      } else {
        saveFile(file.blob, file.filename);
        setOutcome({ kind: "done", message: `Downloaded ${file.filename}.` });
      }
    } catch (error) {
      setOutcome({ kind: "error", message: exportErrorMessage(error) });
    } finally {
      setIsPending(false);
    }
  }

  return (
    <ConfirmationDialog
      actions={
        <button className="button psl-vault-action-button" disabled={isPending} onClick={onClose} type="button">
          Close
        </button>
      }
      closeAriaLabel="Close export"
      headingId={headingId}
      isOpen
      isPending={isPending}
      onClose={onClose}
      title={`Export ${name}`}
    >
      <ul className="psl-export-formats" role="list">
        {FORMATS.map((choice) => {
          const hasCopy = isDeck && (choice.format === "moxfield" || choice.format === "archidekt");
          return (
            <li className="psl-export-format" key={choice.format}>
              <div>
                <strong>{choice.label}</strong>
                <p className="help">{isDeck ? choice.deck : choice.collection}</p>
              </div>
              <div className="psl-export-format-actions">
                <button
                  aria-label={`Download ${choice.label}`}
                  className="button psl-vault-action-button"
                  disabled={isPending}
                  onClick={() => void run(choice, false)}
                  type="button"
                >
                  Download
                </button>
                {hasCopy ? (
                  <button
                    aria-label={`Copy ${choice.label}`}
                    className="button psl-vault-action-button"
                    disabled={isPending}
                    onClick={() => void run(choice, true)}
                    type="button"
                  >
                    Copy
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {note ? <p className="help">{note}</p> : null}
      {outcome?.kind === "done" ? (
        <p className="help is-success" role="status">
          {outcome.message}
        </p>
      ) : null}
      {outcome?.kind === "error" ? (
        <p className="help is-danger" role="alert">
          {outcome.message}
        </p>
      ) : null}
    </ConfirmationDialog>
  );
}

function saveFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  // Revoked later, not at once: some browsers still read the file after click() returns.
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

class CopyRefusedError extends Error {}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    throw new CopyRefusedError();
  }
}

function exportErrorMessage(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  if (error instanceof CopyRefusedError) {
    return "Your browser didn't allow copying. Download the file instead.";
  }
  return "The export could not be completed. Please try again.";
}
