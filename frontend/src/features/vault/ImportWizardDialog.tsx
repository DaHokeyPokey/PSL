import { useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { flushSync } from "react-dom";

import { ApiClientError } from "../../api/client";
import {
  previewImportFile,
  previewImportText,
  type ImportDestination,
  type ImportPreview
} from "../../api/imports";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ImportPreviewReview } from "./ImportPreviewReview";
import { initialRowStates, type ImportRowState } from "./importReconciliation";
import { safeVaultPersistenceError } from "./VaultCardPresentation";

type ImportSource = "text" | "file";

const SUPPORTED_EXTENSIONS = [".txt", ".csv", ".tsv", ".xlsx"];
const DESTINATIONS: { label: string; value: ImportDestination }[] = [
  { label: "My Vault", value: "profile_vault" },
  { label: "New Profile Deck", value: "profile_deck" }
];
const PREVIEW_FAILED = "The import preview could not be loaded. Please try again.";

// Import errors are 422s whose messages tell the user how to fix the file; the shared client hides 422 text.
function safeImportPreviewError(error: unknown): string {
  const message = error instanceof ApiClientError && error.code?.startsWith("import_") ? error.error?.message.trim() : "";
  return message || safeVaultPersistenceError(error, PREVIEW_FAILED);
}

export function ImportWizardDialog({ onClose }: { onClose: () => void }) {
  const [source, setSource] = useState<ImportSource>("text");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [destination, setDestination] = useState<ImportDestination | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // No preview is the source step; the preview's status picks the next step (#118 worksheet, #119 review).
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  // A worksheet index from the worksheet step; always null on the source step, because every Back clears it.
  const [worksheet, setWorksheet] = useState<number | null>(null);
  // The worksheet step a ready preview came from, so Back can return to it without another request.
  const [worksheetStep, setWorksheetStep] = useState<ImportPreview | null>(null);
  // One entry per row of the shown preview, for the commit step (#121) to build its rows from.
  const [rowStates, setRowStates] = useState<ImportRowState[]>([]);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const hasSource = source === "text" ? text.trim().length > 0 : file !== null;

  function chooseSource(next: ImportSource) {
    // One source at a time, so a preview can never send stale input from the other one.
    setSource(next);
    setText("");
    setFile(null);
    setFileError(null);
  }

  // The browser may skip `accept`, so check the name here; the backend still decides.
  function selectFile(picked: File | undefined) {
    if (!picked) {
      return;
    }
    const isSupported = SUPPORTED_EXTENSIONS.some((extension) => picked.name.toLowerCase().endsWith(extension));
    setFile(isSupported ? picked : null);
    setFileError(
      isSupported ? null : `${picked.name} is not a supported file. Choose a .txt, .csv, .tsv, or .xlsx file.`
    );
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    selectFile(event.target.files?.[0]);
    // Never leave a rejected file showing in the native input.
    event.target.value = "";
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    if (!isPending) {
      selectFile(event.dataTransfer.files[0]);
    }
  }

  function removeFile() {
    flushSync(() => setFile(null));
    fileInputRef.current?.focus();
  }

  // Render the step now so focus can move to its heading instead of falling out of the dialog.
  function showStep(next: ImportPreview | null) {
    // Every step starts its rows from the backend's states, in the same render as the preview.
    flushSync(() => {
      setPreview(next);
      setRowStates(next ? initialRowStates(next) : []);
    });
    stepHeadingRef.current?.focus();
  }

  async function handlePreview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const needsWorksheet = preview?.status === "worksheet_required";
    if (isPending || destination === null || !hasSource || (needsWorksheet && worksheet === null)) {
      return;
    }
    // Every control is about to be disabled, so park focus on the dialog instead of letting it drop to the page.
    event.currentTarget.closest<HTMLElement>('[role="dialog"]')?.focus();
    setIsPending(true);
    setPreviewError(null);
    try {
      const next =
        source === "file" && file
          ? await previewImportFile(destination, file, worksheet)
          : await previewImportText(destination, text);
      // A new worksheet list keeps the choice only while it still offers that sheet.
      if (!next.worksheets.some((sheet) => sheet.index === worksheet)) {
        setWorksheet(null);
      }
      setWorksheetStep(needsWorksheet && next.status === "ready" ? preview : null);
      showStep(next);
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "import_invalid_sheet") {
        setWorksheet(null);
      }
      setPreviewError(safeImportPreviewError(error));
    } finally {
      setIsPending(false);
    }
  }

  function backToSource() {
    setWorksheet(null);
    setPreviewError(null);
    showStep(null);
  }

  const previewAlert = previewError ? (
    <div className="notification is-warning is-light" role="alert">
      {previewError}
    </div>
  ) : null;

  // The worksheet step keeps its chosen sheet; any other review goes back to the source step.
  function backFromReview() {
    if (worksheetStep) {
      showStep(worksheetStep);
    } else {
      backToSource();
    }
  }

  let content;
  let actions;
  if (preview?.status === "worksheet_required") {
    actions = (
      <>
        <button className="button psl-vault-action-button" disabled={isPending} onClick={backToSource} type="button">
          Back
        </button>
        <button
          className="button psl-vault-action-button"
          disabled={isPending || worksheet === null}
          form="import-worksheet-form"
          type="submit"
        >
          {isPending ? "Previewing" : "Continue"}
        </button>
      </>
    );
    content = (
      <form className="psl-import-worksheet-step" id="import-worksheet-form" onSubmit={(event) => void handlePreview(event)}>
        {/* Frozen while pending, like the source step. */}
        <fieldset className="psl-import-wizard" disabled={isPending}>
          <h3 className="psl-import-step-heading" ref={stepHeadingRef} tabIndex={-1}>
            Choose a worksheet
          </h3>
          <p>Workbook: {file?.name}</p>
          <fieldset className="psl-import-worksheet-list" role="radiogroup">
            <legend className="label">Worksheet</legend>
            {preview.worksheets.map((sheet) => (
              <label className="radio" key={sheet.index}>
                <input
                  checked={worksheet === sheet.index}
                  name="import-worksheet"
                  onChange={() => setWorksheet(sheet.index)}
                  type="radio"
                  value={sheet.index}
                />
                <span>{sheet.name}</span>
              </label>
            ))}
          </fieldset>
          {previewAlert}
        </fieldset>
      </form>
    );
  } else if (preview) {
    actions = (
      <>
        <button className="button psl-vault-action-button" onClick={backFromReview} type="button">
          Back
        </button>
        <button className="button psl-vault-action-button" onClick={onClose} type="button">
          Close
        </button>
        {/* The commit step (#121) enables this from the row states' readiness. */}
        <button className="button psl-vault-action-button" disabled type="button">
          Continue
        </button>
      </>
    );
    content = (
      <ImportPreviewReview
        destinationLabel={DESTINATIONS.find((option) => option.value === preview.destination)?.label}
        headingRef={stepHeadingRef}
        onRowStatesChange={setRowStates}
        preview={preview}
        rowStates={rowStates}
      />
    );
  } else {
    actions = (
      <>
        <button className="button psl-vault-action-button" disabled={isPending} onClick={onClose} type="button">
          Cancel
        </button>
        <button
          className="button psl-vault-action-button"
          disabled={isPending || destination === null || !hasSource}
          form="import-source-form"
          type="submit"
        >
          {isPending ? "Previewing" : "Preview import"}
        </button>
      </>
    );
    content = (
      <form id="import-source-form" onSubmit={(event) => void handlePreview(event)}>
        {/* Frozen while pending: the request in flight was built from these inputs. */}
        <fieldset className="psl-import-wizard" disabled={isPending}>
          <h3 className="psl-import-step-heading" ref={stepHeadingRef} tabIndex={-1}>
            Choose a source and destination
          </h3>
          <fieldset className="psl-import-fieldset" role="radiogroup">
            <legend className="label">Source</legend>
            <label className="radio">
              <input checked={source === "text"} name="import-source" onChange={() => chooseSource("text")} type="radio" />
              <span>Paste text</span>
            </label>
            <label className="radio">
              <input checked={source === "file"} name="import-source" onChange={() => chooseSource("file")} type="radio" />
              <span>Upload a file</span>
            </label>
          </fieldset>
          {source === "text" ? (
            <div className="field">
              <label className="label" htmlFor="import-text">
                Card list
              </label>
              <textarea
                aria-describedby="import-text-help"
                className="textarea"
                id="import-text"
                onChange={(event) => setText(event.target.value)}
                rows={6}
                value={text}
              />
              <p className="help" id="import-text-help">
                Paste one card per line, such as 4 Lightning Bolt.
              </p>
            </div>
          ) : file ? (
            <div className="psl-import-selected-file">
              <span>Selected file: {file.name}</span>
              <button className="button psl-vault-toolbar-button" onClick={removeFile} type="button">
                Remove file
              </button>
            </div>
          ) : (
            // Drag and drop is an extra; the labelled input below is the full keyboard path.
            <div
              aria-label="File upload"
              className="psl-import-drop-zone"
              onDragOver={(event) => event.preventDefault()}
              onDrop={handleDrop}
              role="group"
            >
              <p>Drag and drop a file here, or choose one.</p>
              <label className="label" htmlFor="import-file">
                Choose a file
              </label>
              <input
                accept={SUPPORTED_EXTENSIONS.join(",")}
                aria-describedby="import-file-help"
                id="import-file"
                onChange={handleFileChange}
                ref={fileInputRef}
                type="file"
              />
              <p className="help" id="import-file-help">
                Supported files: {SUPPORTED_EXTENSIONS.join(", ")}
              </p>
            </div>
          )}
          {fileError ? (
            <p className="help is-danger" role="alert">
              {fileError}
            </p>
          ) : null}
          <fieldset aria-required="true" className="psl-import-fieldset" role="radiogroup">
            <legend className="label">Destination</legend>
            {DESTINATIONS.map((option) => (
              <label className="radio" key={option.value}>
                <input
                  checked={destination === option.value}
                  name="import-destination"
                  onChange={() => setDestination(option.value)}
                  type="radio"
                />
                <span>{option.label}</span>
              </label>
            ))}
          </fieldset>
          {previewAlert}
        </fieldset>
      </form>
    );
  }

  return (
    <ConfirmationDialog
      actions={actions}
      closeAriaLabel="Close import"
      headingId="import-wizard-heading"
      isOpen
      isPending={isPending}
      onClose={onClose}
      title="Import cards"
    >
      {content}
    </ConfirmationDialog>
  );
}
