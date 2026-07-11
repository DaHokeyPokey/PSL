import { useState } from "react";
import type { ChangeEvent } from "react";

import {
  type AdminMidseasonImportFiles,
  type AdminMidseasonImportPlayer,
  type AdminMidseasonImportPoolPreview,
  type AdminMidseasonImportPreview,
  type AdminMidseasonImportStatus,
  applyMidseasonImport,
  applyMidseasonImportPool,
  discardMidseasonImport,
  finalizeMidseasonImport,
  loadMidseasonImportStatus,
  mapMidseasonImportPlaceholder,
  previewMidseasonImport,
  previewMidseasonImportPool
} from "../../api/admin";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { ToastNotification } from "../../components/ToastNotification";

type PendingAction =
  | { kind: "apply-main" }
  | { kind: "apply-pool" }
  | { kind: "discard" }
  | { kind: "finalize" }
  | { kind: "map"; player: AdminMidseasonImportPlayer }
  | null;

export function MidseasonImportSection() {
  const [mainFiles, setMainFiles] = useState<Partial<AdminMidseasonImportFiles>>({});
  const [mainPreview, setMainPreview] = useState<AdminMidseasonImportPreview | null>(null);
  const [status, setStatus] = useState<AdminMidseasonImportStatus | null>(null);
  const [importId, setImportId] = useState("");
  const [poolFile, setPoolFile] = useState<File | null>(null);
  const [poolPreview, setPoolPreview] = useState<AdminMidseasonImportPoolPreview | null>(null);
  const [selectedPlayerId, setSelectedPlayerId] = useState("");
  const [targetUserIds, setTargetUserIds] = useState<Record<string, string>>({});
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const selectedPlayer = status?.players.find((player) => player.importPlayerId === selectedPlayerId) ?? null;
  const completeMainFiles = readMainFiles(mainFiles);

  function selectMainFile(
    key: keyof AdminMidseasonImportFiles,
    event: ChangeEvent<HTMLInputElement>
  ) {
    const file = event.currentTarget.files?.[0] ?? null;
    setMainFiles((current) => ({ ...current, [key]: file ?? undefined }));
    setMainPreview(null);
  }

  async function previewMainImport() {
    if (!completeMainFiles) {
      setError("Select all four CSV files before previewing.");
      return;
    }
    setIsBusy(true);
    setError(null);
    setNotice(null);
    try {
      setMainPreview(await previewMidseasonImport(completeMainFiles));
    } catch {
      setError("We could not preview this import.");
    } finally {
      setIsBusy(false);
    }
  }

  async function loadStatus() {
    if (!importId.trim()) {
      setError("Enter an import ID to load its status.");
      return;
    }
    setIsBusy(true);
    setError(null);
    try {
      storeStatus(await loadMidseasonImportStatus(importId.trim()));
    } catch {
      setError("We could not load this import status.");
    } finally {
      setIsBusy(false);
    }
  }

  async function previewPool() {
    if (!selectedPlayer || !poolFile) {
      setError("Select an imported player and card-pool CSV before previewing.");
      return;
    }
    setIsBusy(true);
    setError(null);
    setNotice(null);
    try {
      setPoolPreview(await previewMidseasonImportPool(selectedPlayer.importPlayerId, poolFile));
    } catch {
      setError("We could not preview this card pool.");
    } finally {
      setIsBusy(false);
    }
  }

  async function confirmAction() {
    if (!pendingAction) {
      return;
    }
    setIsBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (pendingAction.kind === "apply-main") {
        if (!completeMainFiles || !mainPreview?.isValid) {
          return;
        }
        const result = await applyMidseasonImport(completeMainFiles, mainPreview.digest);
        setImportId(result.importId);
        setMainPreview(null);
        setPendingAction(null);
        try {
          storeStatus(await loadMidseasonImportStatus(result.importId));
          setNotice("Hidden import created. Upload each player card pool before finalization.");
        } catch {
          setError("Hidden import created, but status could not load. Load status with its import ID.");
        }
        return;
      }
      if (pendingAction.kind === "apply-pool") {
        if (!selectedPlayer || !poolFile || !poolPreview?.isValid) {
          return;
        }
        await applyMidseasonImportPool(selectedPlayer.importPlayerId, poolFile, poolPreview.digest);
        await refreshStatus();
        setPoolPreview(null);
        setPoolFile(null);
        setNotice(`Card pool replaced for ${selectedPlayer.displayName}.`);
      }
      if (pendingAction.kind === "map") {
        const targetUserId = targetUserIds[pendingAction.player.importPlayerId]?.trim();
        if (!targetUserId) {
          setError("Enter registered account ID before confirming a mapping.");
          return;
        }
        await mapMidseasonImportPlaceholder(pendingAction.player.importPlayerId, targetUserId);
        await refreshStatus();
        setNotice(`${pendingAction.player.displayName} mapped to registered account.`);
      }
      if (pendingAction.kind === "discard" && status) {
        await discardMidseasonImport(status.importId);
        setStatus(null);
        setPoolPreview(null);
        setNotice("Hidden import discarded.");
      }
      if (pendingAction.kind === "finalize" && status) {
        await finalizeMidseasonImport(status.importId);
        await refreshStatus();
        setNotice("Imported season finalized.");
      }
      setPendingAction(null);
    } catch {
      setError("We could not complete this import action.");
    } finally {
      setIsBusy(false);
    }
  }

  function storeStatus(nextStatus: AdminMidseasonImportStatus) {
    setStatus(nextStatus);
    setImportId(nextStatus.importId);
    setSelectedPlayerId((current) => current || nextStatus.players[0]?.importPlayerId || "");
  }

  async function refreshStatus() {
    if (!status) {
      return;
    }
    storeStatus(await loadMidseasonImportStatus(status.importId));
  }

  return (
    <div className="psl-admin-section-stack">
      {notice ? <ToastNotification onDismiss={() => setNotice(null)} tone="success">{notice}</ToastNotification> : null}
      {error ? <div className="notification is-warning is-light" role="alert">{error}</div> : null}
      {isBusy ? <p aria-live="polite" className="psl-admin-status" role="status">Processing import…</p> : null}

      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Import files</h3>
            <p className="subtitle is-6">Preview synthetic CSV data before creating hidden season records.</p>
          </div>
        </div>
        <div className="psl-admin-member-toolbar">
          <CsvInput label="Season CSV" onChange={(event) => selectMainFile("season", event)} />
          <CsvInput label="Season sets CSV" onChange={(event) => selectMainFile("seasonSets", event)} />
          <CsvInput label="Players CSV" onChange={(event) => selectMainFile("players", event)} />
          <CsvInput label="Matches CSV" onChange={(event) => selectMainFile("matches", event)} />
        </div>
        <button className="button psl-vault-action-button" disabled={isBusy} onClick={() => void previewMainImport()} type="button">
          Preview import
        </button>
        {mainPreview ? <ImportPreview preview={mainPreview} /> : null}
        {mainPreview?.isValid ? (
          <button className="button is-primary" disabled={isBusy} onClick={() => setPendingAction({ kind: "apply-main" })} type="button">
            Confirm hidden import
          </button>
        ) : null}
      </article>

      <article className="psl-admin-panel">
        <div className="psl-admin-panel-header">
          <div>
            <h3 className="title is-5">Import status</h3>
            <p className="subtitle is-6">Resume an existing hidden import with its opaque import ID.</p>
          </div>
        </div>
        <div className="psl-admin-member-toolbar">
          <label className="field">
            <span className="label">Import ID</span>
            <span className="control"><input className="input" onChange={(event) => setImportId(event.target.value)} value={importId} /></span>
          </label>
          <button className="button psl-vault-action-button" disabled={isBusy} onClick={() => void loadStatus()} type="button">Load status</button>
        </div>
        {status ? <ImportStatus status={status} /> : null}
      </article>

      {status ? (
        <article className="psl-admin-panel">
          <div className="psl-admin-panel-header">
            <div>
              <h3 className="title is-5">Player card pools</h3>
              <p className="subtitle is-6">Each confirmed CSV replaces one imported player’s full nonfoil pool.</p>
            </div>
          </div>
          <label className="field">
            <span className="label">Imported player</span>
            <span className="select is-fullwidth">
              <select onChange={(event) => { setSelectedPlayerId(event.target.value); setPoolPreview(null); }} value={selectedPlayerId}>
                <option value="">Select player</option>
                {status.players.map((player) => <option key={player.importPlayerId} value={player.importPlayerId}>{player.displayName}</option>)}
              </select>
            </span>
          </label>
          <CsvInput label="Card pool CSV" onChange={(event) => { setPoolFile(event.currentTarget.files?.[0] ?? null); setPoolPreview(null); }} />
          <button className="button psl-vault-action-button" disabled={isBusy} onClick={() => void previewPool()} type="button">Preview card pool</button>
          {poolPreview ? <PoolPreview preview={poolPreview} /> : null}
          {poolPreview?.isValid ? <button className="button is-primary" disabled={isBusy} onClick={() => setPendingAction({ kind: "apply-pool" })} type="button">Confirm pool replacement</button> : null}
          <div className="psl-admin-audit-list">
            {status.players.filter((player) => player.isPlaceholder && !player.isMapped).map((player) => (
              <div className="psl-admin-audit-row" key={player.importPlayerId}>
                <strong>{player.displayName}</strong>
                <label className="field">
                  <span className="label">Registered account ID</span>
                  <span className="control"><input className="input" onChange={(event) => setTargetUserIds((current) => ({ ...current, [player.importPlayerId]: event.target.value }))} value={targetUserIds[player.importPlayerId] ?? ""} /></span>
                </label>
                <button className="button" disabled={isBusy} onClick={() => setPendingAction({ kind: "map", player })} type="button">Map account</button>
              </div>
            ))}
          </div>
          <div className="buttons">
            <button className="button is-warning" disabled={isBusy || status.status === "finalized"} onClick={() => setPendingAction({ kind: "discard" })} type="button">Discard hidden import</button>
            <button className="button is-primary" disabled={isBusy || !status.canFinalize} onClick={() => setPendingAction({ kind: "finalize" })} type="button">Finalize imported season</button>
          </div>
        </article>
      ) : null}

      <ConfirmationDialog
        actions={<><button className="button" disabled={isBusy} onClick={() => setPendingAction(null)} type="button">Cancel</button><button className="button is-primary" disabled={isBusy} onClick={() => void confirmAction()} type="button">{isBusy ? "Working" : confirmationLabel(pendingAction)}</button></>}
        closeAriaLabel="Close import confirmation"
        headingId="midseason-import-confirmation-heading"
        isOpen={pendingAction !== null}
        isPending={isBusy}
        onClose={() => setPendingAction(null)}
        title="Confirm import action"
      >
        <p>{confirmationMessage(pendingAction)}</p>
      </ConfirmationDialog>
    </div>
  );
}

function CsvInput({ label, onChange }: { label: string; onChange: (event: ChangeEvent<HTMLInputElement>) => void }) {
  return <label className="field"><span className="label">{label}</span><span className="control"><input accept=".csv,text/csv" className="input" onChange={onChange} type="file" /></span></label>;
}

function ImportPreview({ preview }: { preview: AdminMidseasonImportPreview }) {
  return <div className="content"><p><strong>{preview.aggregates.player_count ?? 0} imported player{preview.aggregates.player_count === 1 ? "" : "s"}</strong></p><ImportErrors errors={preview.errors} /></div>;
}

function PoolPreview({ preview }: { preview: AdminMidseasonImportPoolPreview }) {
  return <div className="content"><p><strong>{preview.totalQuantity} cards</strong> · Added {preview.diff.added ?? 0}, changed {preview.diff.changed ?? 0}, removed {preview.diff.removed ?? 0}</p><ImportErrors errors={preview.errors} /></div>;
}

function ImportStatus({ status }: { status: AdminMidseasonImportStatus }) {
  return <div className="content"><p><strong>{status.seasonName}</strong> · {status.poolUploadedCount} pools uploaded, {status.poolPendingCount} pending.</p></div>;
}

function ImportErrors({ errors }: { errors: { code: string; file: string; message: string; row: number | null }[] }) {
  return errors.length ? <ul>{errors.map((error, index) => <li key={`${error.file}-${error.row}-${error.code}-${index}`}>{error.file}{error.row !== null ? ` row ${error.row}` : ""}: {error.message}</li>)}</ul> : null;
}

function readMainFiles(files: Partial<AdminMidseasonImportFiles>): AdminMidseasonImportFiles | null {
  return files.season && files.seasonSets && files.players && files.matches ? files as AdminMidseasonImportFiles : null;
}

function confirmationLabel(action: PendingAction): string {
  if (action?.kind === "apply-main") return "Create hidden import";
  if (action?.kind === "apply-pool") return "Replace card pool";
  if (action?.kind === "discard") return "Discard import";
  if (action?.kind === "finalize") return "Finalize season";
  return "Map account";
}

function confirmationMessage(action: PendingAction): string {
  if (action?.kind === "apply-main") return "Create hidden season records from this preview?";
  if (action?.kind === "apply-pool") return "Replace this player’s complete card pool?";
  if (action?.kind === "discard") return "Discard this hidden import and all import-owned records?";
  if (action?.kind === "finalize") return "Reveal this imported season after all pools pass validation?";
  return action ? `Map ${action.player.displayName} to this registered account?` : "";
}
