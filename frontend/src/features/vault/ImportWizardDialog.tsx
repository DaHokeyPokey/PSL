import { ClipboardList, FileSpreadsheet, FileText, Upload } from "lucide-react";
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useSearchParams } from "react-router-dom";

import { ApiClientError } from "../../api/client";
import type { ProfileDeckSummary } from "../../api/decks";
import {
  commitImportToProfileDeck,
  commitImportToProfileVault,
  previewImportFile,
  previewImportText,
  type ImportDestination,
  type ImportPreview
} from "../../api/imports";
import type { ProfileVaultDetail } from "../../api/profile";
import {
  ANNOUNCEMENT_LOST_NOTE,
  announce,
  askOpener,
  OPEN_DECK_REPLY_TIMEOUT_MS,
  OPENER_UNREACHABLE,
  type OpenerRequest,
  useAnnouncements,
  ViewerWindowFrame,
  WindowBlockedNote
} from "../../app/viewerWindows";
import { countLabel, formatCount } from "../../app/formatCount";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ToastNotification } from "../../components/ToastNotification";
import { useIsPhone } from "../../components/useIsPhone";
import { importFacts, ImportPreviewReview, ImportSummary } from "./ImportPreviewReview";
import {
  importCommitRows,
  importedPrintingRows,
  importReadiness,
  initialRowStates,
  sectionExclusionReason,
  type ImportedPrintingRow,
  type ImportRowState
} from "./importReconciliation";
import { safeVaultPersistenceError } from "./VaultCardPresentation";
import { VAULT_DECK_SIZE_OPTIONS, type VaultDeckSize } from "./vaultDeckBuilderTypes";

type ImportSource = "text" | "file";
type ImportResult =
  | { destination: "profile_vault"; rows: number; quantity: number }
  | { destination: "profile_deck"; deck: ProfileDeckSummary };
// `outcomeUnknown` when no backend error body vouches for the rollback, so a retry could import twice (AID-097).
type CommitError = { messages: string[]; outcomeUnknown: boolean };

const SUPPORTED_EXTENSIONS = [".txt", ".csv", ".tsv", ".xlsx"];
// Where focus waits while every control is disabled: the pop-up, or the Import window's panel (#755).
const PARKING_PANEL = '[role="dialog"], .psl-viewer-window-panel';
const SOURCES = [
  { Icon: ClipboardList, label: "Paste text", value: "text" },
  { Icon: Upload, label: "Upload a file", value: "file" }
] as const;
const DESTINATIONS: { hint: string; label: string; value: ImportDestination }[] = [
  { hint: "Adds the copies to the cards already in My Vault.", label: "My Vault", value: "profile_vault" },
  {
    hint: "Creates a new deck. Only mainboard and commander rows go in.",
    label: "New Profile Deck",
    value: "profile_deck"
  }
];
const PREVIEW_FAILED = "The import preview could not be loaded. Please try again.";

// Import errors keep their own message even as a 5xx, such as a provider link that would not load.
function safeImportPreviewError(error: unknown): string {
  const message = error instanceof ApiClientError && error.code?.startsWith("import_") ? error.error?.message.trim() : "";
  return message || safeVaultPersistenceError(error, PREVIEW_FAILED);
}

const NOTHING_CHANGED = "Import could not be completed. No changes were made.";
const OPEN_DECK_REFUSED = "The PSL page that opened this window couldn't open the deck. Try again, or open it from there.";
const OPEN_DECK_UNCONFIRMED = "Couldn't confirm the deck opened. Check the PSL page or try again.";
const OUTCOME_UNKNOWN =
  "We couldn't confirm whether the import finished. Reload the page to see your current Vault and decks before importing again.";

// Only a structured backend error body vouches that the import was rolled back (AID-095). Anything else,
// including a success status whose body could not be read, may have imported, so it is unknown (AID-098).
function commitFailure(error: unknown): CommitError {
  if (!(error instanceof ApiClientError) || error.error === null) {
    return { messages: [OUTCOME_UNKNOWN], outcomeUnknown: true };
  }
  const isDesigned = error.code?.startsWith("import_");
  // Import messages, kept even on a 5xx, end with the same sentence the first line already says.
  const message = isDesigned ? error.error.message.replace(/\s*No changes were made\.$/, "").trim() : "";
  const details = error.error.details;
  const lines =
    typeof details === "object" && details !== null && "line_numbers" in details && Array.isArray(details.line_numbers)
      ? details.line_numbers
      : [];
  const lineMessages = lines.length > 0 ? [`Affected lines: ${lines.join(", ")}.`] : [];
  return { messages: [NOTHING_CHANGED, message || error.userMessage, ...lineMessages], outcomeUnknown: false };
}

type ProfileImport = {
  // The page takes what a commit returned, so it never shows or saves a stale Vault or deck list (AID-097).
  onDeckImported: (deck: ProfileDeckSummary) => void;
  // The Import window waits for the page that opened it to open the deck (#755).
  isOpeningDeck?: boolean;
  onOpenDeck: (deckId: string) => void;
  // The Import window reloads the page that opened it after an unknown outcome, never itself (#755).
  onReloadPage?: () => void;
  onVaultImported: (vault: ProfileVaultDetail) => void;
  // A Vault save replaces the whole Vault, so a Vault import waits until unsaved edits are saved.
  vaultIsDirty: boolean;
  weeklyAdd?: undefined;
};

// Weekly Add (#248): a fixed destination, and confirming hands the rows to the page; nothing is committed here.
export type WeeklyAddImport = {
  seasonId: string;
  // What the Weekly Add draft leaves, counted as its save counts it (AID-105).
  cardsLeftThisWeek: number;
  cardsLeftThisSeason: number;
  onConfirm: (rows: ImportedPrintingRow[]) => void;
};

type ImportStep = "Source" | "Worksheet" | "Review" | "Confirm";

// Where the import is (#794). `current` is null once it is done, when every step is checked off.
function ImportSteps({ current, hasWorksheet }: { current: ImportStep | null; hasWorksheet: boolean }) {
  const steps: ImportStep[] = hasWorksheet
    ? ["Source", "Worksheet", "Review", "Confirm"]
    : ["Source", "Review", "Confirm"];
  const position = current === null ? steps.length : steps.indexOf(current);
  return (
    <ol aria-label="Steps" className="psl-import-steps" role="list">
      {steps.map((step, index) => (
        <li
          aria-current={index === position ? "step" : undefined}
          className={index < position ? "is-done" : undefined}
          key={step}
        >
          <span>
            <i aria-hidden="true">{index < position ? "✓" : index + 1}</i>
            {step}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function ImportWizardDialog(
  props: {
    // In the Import's own window (#475), or in-page standing in for a window the browser blocked.
    inWindow?: boolean;
    // What the Import window has to say above the step, such as that its opener didn't answer.
    notice?: ReactNode;
    onClose: () => void;
    windowBlocked?: boolean;
  } & (ProfileImport | { weeklyAdd: WeeklyAddImport })
) {
  const { onClose, weeklyAdd } = props;
  const [source, setSource] = useState<ImportSource>("text");
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [destination, setDestination] = useState<ImportDestination | null>(weeklyAdd ? "season_weekly_add" : null);
  const [isPending, setIsPending] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  // No preview is the source step; the preview's status picks the next step (#118 worksheet, #119 review).
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  // A worksheet index from the worksheet step; always null on the source step, because every Back clears it.
  const [worksheet, setWorksheet] = useState<number | null>(null);
  // The worksheet step a ready preview came from, so Back can return to it without another request.
  const [worksheetStep, setWorksheetStep] = useState<ImportPreview | null>(null);
  // One entry per row of the shown preview, for the confirmation step to build its commit rows from.
  const [rowStates, setRowStates] = useState<ImportRowState[]>([]);
  // The confirmation step of a ready preview; Back returns to its review with the row states kept.
  const [isConfirming, setIsConfirming] = useState(false);
  const [deckName, setDeckName] = useState("");
  const [deckSize, setDeckSize] = useState<VaultDeckSize>(40);
  const [commitError, setCommitError] = useState<CommitError | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const stepHeadingRef = useRef<HTMLHeadingElement>(null);
  // The title is the window's h1 and the pop-up's h2, and each step's heading is the next level (#684).
  const Title = props.inWindow ? "h1" : "h2";
  const StepHeading = props.inWindow ? "h2" : "h3";
  const isPhone = useIsPhone();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const commitAlertRef = useRef<HTMLDivElement>(null);

  // The first control is the header's Cancel, so an Enter right after opening would close the import.
  useEffect(() => {
    stepHeadingRef.current?.focus();
  }, []);

  const hasSource = source === "text" ? text.trim().length > 0 : file !== null;
  const destinationLabel = weeklyAdd
    ? "Weekly Add"
    : DESTINATIONS.find((option) => option.value === preview?.destination)?.label;
  const isReady = preview !== null && importReadiness(preview, rowStates).ready;
  const commitRows = preview ? importCommitRows(preview, rowStates) : [];
  const importTotal = commitRows.reduce((total, row) => total + row.quantity, 0);
  const weeklyAddOverage = !weeklyAdd
    ? null
    : importTotal > weeklyAdd.cardsLeftThisWeek
      ? `Too many cards to import: ${weeklyAdd.cardsLeftThisWeek} left this week.`
      : importTotal > weeklyAdd.cardsLeftThisSeason
        ? `Too many cards to import: ${weeklyAdd.cardsLeftThisSeason} left this season.`
        : null;
  const isVaultImport = preview?.destination === "profile_vault";
  const isDeckImport = preview?.destination === "profile_deck";
  const canCommit =
    isReady &&
    !commitError?.outcomeUnknown &&
    (props.weeklyAdd !== undefined
      ? weeklyAddOverage === null
      : isVaultImport
        ? !props.vaultIsDirty
        : deckName.trim().length > 0);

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
    event.currentTarget.closest<HTMLElement>(PARKING_PANEL)?.focus();
    setIsPending(true);
    setPreviewError(null);
    try {
      const next =
        source === "file" && file
          ? await previewImportFile(destination, file, worksheet, weeklyAdd?.seasonId)
          : await previewImportText(destination, text, weeklyAdd?.seasonId);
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

  // Moves between the review and the confirmation of the same preview; the row states stay as they are.
  function showConfirmation(next: boolean) {
    flushSync(() => {
      setIsConfirming(next);
      setCommitError(null);
    });
    stepHeadingRef.current?.focus();
  }

  async function handleCommit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isPending || !preview || !canCommit) {
      return;
    }
    if (props.weeklyAdd !== undefined) {
      // The rows only join the draft; the Weekly Add save stays the one write and check.
      props.weeklyAdd.onConfirm(importedPrintingRows(preview, rowStates));
      onClose();
      return;
    }
    // Every control is about to be disabled, so park focus on the dialog instead of letting it drop to the page.
    event.currentTarget.closest<HTMLElement>(PARKING_PANEL)?.focus();
    setIsPending(true);
    setCommitError(null);
    try {
      let next: ImportResult;
      if (preview.destination === "profile_vault") {
        props.onVaultImported(await commitImportToProfileVault(commitRows));
        next = {
          destination: "profile_vault",
          rows: commitRows.length,
          quantity: commitRows.reduce((total, row) => total + row.quantity, 0)
        };
      } else {
        const deck = await commitImportToProfileDeck({
          minimumLegalCardCount: deckSize,
          name: deckName.trim(),
          rows: commitRows
        });
        props.onDeckImported(deck);
        next = { destination: "profile_deck", deck };
      }
      flushSync(() => setResult(next));
      stepHeadingRef.current?.focus();
    } catch (error) {
      flushSync(() => setCommitError(commitFailure(error)));
      commitAlertRef.current?.focus();
    } finally {
      setIsPending(false);
    }
  }

  // The success message's sentence, which also stays under the result's heading (#794).
  const resultText =
    result &&
    (result.destination === "profile_vault"
      ? `Added ${countLabel(result.rows, "row")}, ${countLabel(result.quantity, "card")} in total, to My Vault.`
      : `Created ${result.deck.name} with ${countLabel(result.deck.cardCount, "card")}.`);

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

  // On a phone the buttons are a bar under the step, with Back as its plain one.
  const backClassName = isPhone ? "button is-ghost" : "button";
  let step: ImportStep | null;
  let content;
  let actions;
  // Only a profile import has a result; a Weekly Add import closes on confirm.
  if (result && props.weeklyAdd === undefined) {
    step = null;
    actions = (
      <>
        <button className="button" onClick={onClose} type="button">
          Close
        </button>
        {result.destination === "profile_vault" ? (
          // The wizard opens from the Vault pane, so closing it shows the Vault with the imported cards.
          <button className="button is-primary" onClick={onClose} type="button">
            Open Vault
          </button>
        ) : (
          <button
            aria-busy={props.isOpeningDeck || undefined}
            className="button is-primary"
            disabled={props.isOpeningDeck}
            onClick={() => props.onOpenDeck(result.deck.id)}
            type="button"
          >
            {props.isOpeningDeck ? "Opening the deck…" : "Open Deck"}
          </button>
        )}
      </>
    );
    content = (
      <div className="psl-import-step">
        <div className="psl-import-main is-narrow">
          <StepHeading className="psl-import-step-heading" ref={stepHeadingRef} tabIndex={-1}>
            {result.destination === "profile_vault" ? "Added to My Vault" : "Profile Deck created"}
          </StepHeading>
          <p className="psl-import-result">{resultText}</p>
        </div>
      </div>
    );
  } else if (preview?.status === "worksheet_required") {
    step = "Worksheet";
    actions = (
      <>
        <button className={backClassName} disabled={isPending} onClick={backToSource} type="button">
          Back
        </button>
        <button
          className="button is-primary"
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
          <div className="psl-import-step is-short">
            <div className="psl-import-main">
              <StepHeading className="psl-import-step-heading" ref={stepHeadingRef} tabIndex={-1}>
                Choose a worksheet
              </StepHeading>
              <div className="psl-import-file">
                <FileSpreadsheet aria-hidden="true" className="psl-vault-icon" size={16} />
                <p>Workbook: {file?.name}</p>
              </div>
              <fieldset className="psl-import-fieldset" role="radiogroup">
                <legend className="label">Worksheet</legend>
                <div className="psl-import-sheets">
                  {preview.worksheets.map((sheet) => (
                    <label key={sheet.index}>
                      <input
                        checked={worksheet === sheet.index}
                        className="psl-radio"
                        name="import-worksheet"
                        onChange={() => setWorksheet(sheet.index)}
                        type="radio"
                        value={sheet.index}
                      />
                      <span>{sheet.name}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {previewAlert}
            </div>
            <div className="psl-import-side">
              <ImportSummary facts={importFacts(preview, destinationLabel)} heading={StepHeading} />
            </div>
          </div>
        </fieldset>
      </form>
    );
  } else if (preview && isConfirming) {
    step = "Confirm";
    const notImported = preview.rows.filter((_row, position) => rowStates[position]?.excluded);
    const sectionCounts = new Map<string, number>();
    notImported.forEach((row) => {
      if (row.section) {
        sectionCounts.set(row.section, (sectionCounts.get(row.section) ?? 0) + 1);
      }
    });
    const sectionList = Array.from(sectionCounts, ([section, count]) => `${section} (${countLabel(count, "row")})`).join(", ");
    const summary = [
      ["Destination", destinationLabel],
      ["Source", preview.filename ?? "Pasted text"],
      ["Rows to import", commitRows.length],
      ["Total quantity", commitRows.reduce((total, row) => total + row.quantity, 0)],
      ["Rows not imported", notImported.length],
      ["Unresolved", notImported.filter((row) => row.status === "unresolved").length],
      [
        "Unsupported",
        notImported.filter((row) => row.status === "unsupported" || sectionExclusionReason(row, preview.destination)).length
      ]
    ] as const;
    actions = commitError?.outcomeUnknown ? (
      <>
        <button className="button" onClick={onClose} type="button">
          Close
        </button>
        <button
          className="button is-primary"
          onClick={() => ("onReloadPage" in props && props.onReloadPage ? props.onReloadPage() : window.location.reload())}
          type="button"
        >
          Reload page
        </button>
      </>
    ) : (
      <>
        <button className={backClassName} disabled={isPending} onClick={() => showConfirmation(false)} type="button">
          Back
        </button>
        <button className={isPhone ? "button" : "button is-ghost"} disabled={isPending} onClick={onClose} type="button">
          Cancel
        </button>
        <button
          className="button is-primary"
          disabled={isPending || !canCommit}
          form="import-confirm-form"
          // Continue sat in this spot, so a double-click on it would import without the confirmation being seen.
          onClick={(event) => {
            if (event.detail > 1) {
              event.preventDefault();
            }
          }}
          type="submit"
        >
          {isPending ? "Importing…" : weeklyAdd ? "Add to Weekly Add" : isVaultImport ? "Add to My Vault" : "Create Profile Deck"}
        </button>
      </>
    );
    content = (
      <form id="import-confirm-form" onSubmit={(event) => void handleCommit(event)}>
        {/* Frozen while pending, and for good once the outcome is unknown, so nothing can resend the import. */}
        <fieldset className="psl-import-wizard" disabled={isPending || commitError?.outcomeUnknown}>
          <div className="psl-import-step">
            <div className="psl-import-main is-narrow">
              <StepHeading className="psl-import-step-heading" ref={stepHeadingRef} tabIndex={-1}>
                {weeklyAdd
                  ? "Add these quantities to Weekly Add"
                  : isVaultImport
                    ? "Add these quantities to My Vault"
                    : "Create a Profile Deck"}
              </StepHeading>
              {isVaultImport ? <p>These quantities are added to the cards already in My Vault.</p> : null}
              {weeklyAdd ? (
                <p>These quantities are added to your Weekly Add picks. Save Weekly Add to keep them.</p>
              ) : null}
              <dl className="psl-import-summary psl-import-totals">
                {summary.map(([term, value]) => (
                  <div key={term}>
                    <dt>{term}</dt>
                    <dd>{typeof value === "number" ? formatCount(value) : value}</dd>
                  </div>
                ))}
              </dl>
              {notImported.length > 0 ? (
                <div className="notification is-warning is-light">
                  <p>{`${countLabel(notImported.length, "row")} will not be imported.`}</p>
                  {isDeckImport && sectionList ? <p>{`Not imported by section: ${sectionList}.`}</p> : null}
                </div>
              ) : null}
              {props.weeklyAdd === undefined && isVaultImport && props.vaultIsDirty ? (
                <p className="notification is-warning is-light">Save your Vault changes before importing into My Vault.</p>
              ) : null}
              {!isDeckImport ? null : (
                <div className="psl-import-deck-fields">
                  <div>
                    <label className="label" htmlFor="import-deck-name">
                      Deck name
                    </label>
                    {/* The backend's DECK_NAME_MAX_LENGTH. */}
                    <input
                      className="input"
                      id="import-deck-name"
                      maxLength={120}
                      onChange={(event) => setDeckName(event.target.value)}
                      required
                      type="text"
                      value={deckName}
                    />
                  </div>
                  <div>
                    <label className="label" htmlFor="import-deck-size">
                      Deck size
                    </label>
                    <div className="select">
                      <select
                        id="import-deck-size"
                        onChange={(event) => setDeckSize(Number(event.target.value) as VaultDeckSize)}
                        value={deckSize}
                      >
                        {VAULT_DECK_SIZE_OPTIONS.map((size) => (
                          <option key={size} value={size}>
                            {size}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}
              {commitError ? (
                <div className="notification is-danger is-light" ref={commitAlertRef} role="alert" tabIndex={-1}>
                  {commitError.messages.map((message) => (
                    <p key={message}>{message}</p>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </fieldset>
      </form>
    );
  } else if (preview) {
    step = "Review";
    actions = (
      <>
        <button className={backClassName} onClick={backFromReview} type="button">
          Back
        </button>
        <button className="button" onClick={onClose} type="button">
          Close
        </button>
        <button
          className="button is-primary"
          disabled={!isReady || weeklyAddOverage !== null}
          onClick={() => showConfirmation(true)}
          type="button"
        >
          Continue
        </button>
      </>
    );
    content = (
      <ImportPreviewReview
        destinationLabel={destinationLabel}
        heading={StepHeading}
        headingRef={stepHeadingRef}
        onRowStatesChange={setRowStates}
        preview={preview}
        rowStates={rowStates}
      >
        {weeklyAdd ? (
          <div aria-live="polite" className="psl-weekly-add-allowance">
            <p>{`Import total: ${countLabel(importTotal, "card")}. ${weeklyAdd.cardsLeftThisWeek} left this week, ${weeklyAdd.cardsLeftThisSeason} left this season.`}</p>
            {weeklyAddOverage ? <p className="psl-import-error">{weeklyAddOverage}</p> : null}
          </div>
        ) : null}
      </ImportPreviewReview>
    );
  } else {
    step = "Source";
    actions = (
      <>
        <button className="button is-ghost" disabled={isPending} onClick={onClose} type="button">
          Cancel
        </button>
        <button
          className="button is-primary"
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
          <div className="psl-import-step">
            <div className="psl-import-main">
              <StepHeading className="psl-import-step-heading" ref={stepHeadingRef} tabIndex={-1}>
                {weeklyAdd ? "Choose a source" : "Choose a source and destination"}
              </StepHeading>
              <fieldset className="psl-import-fieldset" role="radiogroup">
                {/* A phone's tabs go without the title over them. */}
                <legend className={isPhone ? "is-sr-only" : "label"}>Source</legend>
                <div className="psl-vault-pane-tabs psl-import-tabs">
                  {SOURCES.map(({ Icon, label, value }) => (
                    <label
                      className={source === value ? "psl-vault-pane-tab is-active" : "psl-vault-pane-tab"}
                      key={value}
                    >
                      <input
                        checked={source === value}
                        name="import-source"
                        onChange={() => chooseSource(value)}
                        type="radio"
                      />
                      <Icon aria-hidden="true" className="psl-vault-icon" size={16} />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
              {source === "text" ? (
                <div>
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
                <div className="psl-import-file">
                  <FileText aria-hidden="true" className="psl-vault-icon" size={16} />
                  <p>Selected file: {file.name}</p>
                  <button className="button is-small" onClick={removeFile} type="button">
                    Remove file
                  </button>
                </div>
              ) : (
                <div>
                  {/* Drag and drop is an extra; the labelled input is the full keyboard path. */}
                  <div
                    aria-label="File upload"
                    className="psl-import-drop-zone"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={handleDrop}
                    role="group"
                  >
                    <Upload aria-hidden="true" className="psl-vault-icon" size={24} />
                    <p>Drag and drop a file here, or choose one.</p>
                    {/* The file input lies unseen over its label, so the button takes its clicks and focus. */}
                    <label className="button is-small psl-import-choose-file">
                      Choose a file
                      <input
                        accept={SUPPORTED_EXTENSIONS.join(",")}
                        aria-describedby="import-file-help"
                        onChange={handleFileChange}
                        ref={fileInputRef}
                        type="file"
                      />
                    </label>
                  </div>
                  {/* Keyed apart, so the error is a new element and its alert is announced. */}
                  {fileError ? (
                    <p className="help psl-import-error" id="import-file-help" key="error" role="alert">
                      {fileError}
                    </p>
                  ) : (
                    <p className="help" id="import-file-help" key="help">
                      Supported files: {SUPPORTED_EXTENSIONS.join(", ")}
                    </p>
                  )}
                </div>
              )}
              {previewAlert}
            </div>
            {weeklyAdd ? null : (
              <fieldset aria-required="true" className="psl-import-fieldset psl-import-side" role="radiogroup">
                <legend className={isPhone ? "label" : "psl-import-side-title"}>Destination</legend>
                {DESTINATIONS.map(({ hint, label, value }) => (
                  <div className="psl-import-option" key={value}>
                    <input
                      aria-describedby={`import-${value}-hint`}
                      checked={destination === value}
                      className="psl-radio"
                      id={`import-${value}`}
                      name="import-destination"
                      onChange={() => setDestination(value)}
                      type="radio"
                    />
                    <label htmlFor={`import-${value}`}>{label}</label>
                    <small id={`import-${value}-hint`}>{hint}</small>
                  </div>
                ))}
              </fieldset>
            )}
          </div>
        </fieldset>
      </form>
    );
  }

  return (
    <>
      <ConfirmationDialog
        header={
          <header className="psl-panel-header psl-import-header">
            <img alt="" src="/psl-symbol.png" />
            <Title className="psl-panel-title" id="import-wizard-heading">
              Import cards
            </Title>
            <ImportSteps
              current={step}
              hasWorksheet={preview !== null && (preview.status === "worksheet_required" || worksheetStep !== null)}
            />
            {/* New buttons for each step: a reused one fades from its last color, and the click on Continue would submit the confirmation. */}
            <div className="psl-panel-actions" key={step}>
              {actions}
            </div>
            {props.inWindow ? null : (
              <button
                aria-label="Close import"
                className="psl-vault-modal-close"
                disabled={isPending}
                onClick={onClose}
                type="button"
              />
            )}
          </header>
        }
        headingId="import-wizard-heading"
        inWindow={props.inWindow}
        isOpen
        isPending={isPending}
        onClose={onClose}
        title="Import cards"
      >
        <div className="psl-import-body">
          {props.windowBlocked ? <WindowBlockedNote /> : null}
          {props.notice}
          {content}
        </div>
      </ConfirmationDialog>
      {/* The result's success message, as for every other change (#361). */}
      {resultText ? <ToastNotification tone="success">{resultText}</ToastNotification> : null}
    </>
  );
}

// The profile Import in its own window (#475). It asks the page that opened it whether that page's Vault has
// unsaved changes, and tells every PSL page what it imported; Open Deck opens the deck on the opener.
export function ImportWindow() {
  const [searchParams] = useSearchParams();
  const openerId = searchParams.get("opener");
  // No answer means no opener with unsaved changes: it was closed, or the window was opened on its own.
  const [vaultIsDirty, setVaultIsDirty] = useState(false);
  // The import saved, but the other pages could not be told about it.
  const [wasAnnouncementLost, setWasAnnouncementLost] = useState(false);
  // Open Deck or Reload page found no page that opened the window, or that page couldn't open the deck (#755).
  const [openerError, setOpenerError] = useState<string | null>(null);
  // Open Deck is out: its button is busy, so a second click can't send it again.
  const [isOpeningDeck, setIsOpeningDeck] = useState(false);

  useAnnouncements((message) => {
    if (message.type === "vault-draft" && message.pageId === openerId) {
      setVaultIsDirty(message.dirty);
    }
  });

  useEffect(() => {
    if (openerId) {
      announce({ pageId: openerId, type: "vault-draft-query" });
    }
  }, [openerId]);

  // Closes only once the page that opened the window answers that it took the command (#755).
  async function askOpenerOrSay(request: OpenerRequest | null, whatToDo: string, timeoutMs?: number): Promise<boolean> {
    setOpenerError(null);
    const reply = request ? await askOpener(request, timeoutMs) : null;
    if (!reply) {
      setOpenerError(`${OPENER_UNREACHABLE} ${whatToDo}`);
      return false;
    }
    // The page answered but couldn't load the deck, so nothing opened there; or the deck loaded but the page can't
    // tell whether it still shows (#797).
    if (reply.refused) {
      setOpenerError(reply.unconfirmed ? OPEN_DECK_UNCONFIRMED : OPEN_DECK_REFUSED);
      return false;
    }
    return true;
  }

  async function openDeck(deckId: string) {
    setIsOpeningDeck(true);
    const isOpen = await askOpenerOrSay(
      openerId ? { deckId, pageId: openerId, type: "open-deck" } : null,
      "Open the deck from there.",
      OPEN_DECK_REPLY_TIMEOUT_MS
    );
    setIsOpeningDeck(false);
    if (isOpen) {
      window.close();
    }
  }

  // The window keeps its frozen result, so nothing can send the import again from here.
  function reloadOpener() {
    void askOpenerOrSay(
      openerId ? { pageId: openerId, type: "reload-page" } : null,
      "Reload it to see what was imported before importing again."
    );
  }

  return (
    <ViewerWindowFrame hasOwnHeader title="Import cards">
      <ImportWizardDialog
        inWindow
        isOpeningDeck={isOpeningDeck}
        notice={
          <>
            {wasAnnouncementLost ? <p className="notification is-warning is-light">{ANNOUNCEMENT_LOST_NOTE}</p> : null}
            {openerError ? (
              <p className="notification is-warning is-light" role="alert">
                {openerError}
              </p>
            ) : null}
          </>
        }
        onClose={() => window.close()}
        onDeckImported={(deck) => setWasAnnouncementLost(!announce({ deck, type: "profile-deck-imported" }))}
        onOpenDeck={(deckId) => void openDeck(deckId)}
        onReloadPage={reloadOpener}
        onVaultImported={() => setWasAnnouncementLost(!announce({ type: "vault-changed" }))}
        vaultIsDirty={vaultIsDirty}
      />
    </ViewerWindowFrame>
  );
}
