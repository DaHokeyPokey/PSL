import { AlertTriangle, CheckCircle2, Clock3, RefreshCw } from "lucide-react";
import { useEffect, useId, useState } from "react";

import {
  ScryfallSyncRunSummary,
  ScryfallSyncStatus,
  loadScryfallSyncStatus,
  triggerScryfallSync
} from "../../api/admin";
import { ApiClientError } from "../../api/client";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel } from "../../app/formatCount";
import { formatLogTime } from "../../app/formatTime";
import { hasPermission } from "../../auth/permissions";
import { useConfirmAction } from "../../components/useConfirmAction";

const SYNC_STATUS_POLL_MS = 5000;

export function AdminSyncPage() {
  return (
    <section className="section psl-page-section">
      <AdminSyncPanel />
    </section>
  );
}

export function AdminSyncPanel({ showHeader = true }: { showHeader?: boolean } = {}) {
  const session = useAuthSession();
  const canViewSync =
    session.status === "authenticated" &&
    hasPermission(session.user.permissions, "scryfall_sync.read");
  const canRunSync =
    session.status === "authenticated" &&
    hasPermission(session.user.permissions, "scryfall_sync.write");
  const [status, setStatus] = useState<ScryfallSyncStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isRunningSync, setIsRunningSync] = useState(false);
  const disabledReasonId = useId();
  const { confirmAction, confirmElements } = useConfirmAction();

  useEffect(() => {
    if (!canViewSync) {
      return;
    }

    let isMounted = true;
    setIsLoading(true);
    void loadScryfallSyncStatus()
      .then((nextStatus) => {
        if (isMounted) {
          setStatus(nextStatus);
          setError(null);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeAdminError(caught));
        }
      })
      .finally(() => {
        if (isMounted) {
          setIsLoading(false);
        }
      });

    return () => {
      isMounted = false;
    };
  }, [canViewSync]);

  const isSyncRunning = status?.isRunning ?? false;

  useEffect(() => {
    if (!isSyncRunning) {
      return;
    }

    // shortcut: fixed-interval polling while a sync runs; switch to a push channel if more pages need live jobs.
    // A failed check schedules the next one too, so a brief outage cannot leave the page stuck on "running".
    let isActive = true;
    let timer = 0;
    const scheduleCheck = () => {
      timer = window.setTimeout(() => {
        void loadScryfallSyncStatus()
          .then((nextStatus) => {
            if (!isActive) {
              return;
            }
            setError(null);
            setStatus(nextStatus);
            if (nextStatus.isRunning) {
              scheduleCheck();
            }
          })
          .catch((caught) => {
            if (!isActive) {
              return;
            }
            setError(safeAdminError(caught));
            scheduleCheck();
          });
      }, SYNC_STATUS_POLL_MS);
    };
    scheduleCheck();
    return () => {
      isActive = false;
      window.clearTimeout(timer);
    };
  }, [isSyncRunning]);

  function handleRunSync() {
    setError(null);
    confirmAction({
      confirmLabel: "Run sync",
      message: "Start a Scryfall card sync now? It runs in the background.",
      run: async () => {
        setIsRunningSync(true);
        try {
          await triggerScryfallSync();
          setStatus((currentStatus) => ({
            isRunning: true,
            syncMode: currentStatus?.syncMode ?? "manual",
            latestRun: currentStatus?.latestRun ?? null
          }));
        } catch (caught) {
          throw new Error(safeAdminError(caught));
        } finally {
          setIsRunningSync(false);
        }
      },
      success: "Card sync started.",
      title: "Run sync"
    });
  }

  if (!canViewSync) {
    return (
      <div className="notification is-warning is-light">
        You do not have permission to view this page.
      </div>
    );
  }

  let syncTitle = "Loading status";
  if (!isLoading && status) {
    syncTitle = status.isRunning ? "Sync running" : "Ready";
  } else if (!isLoading && error) {
    syncTitle = "Status unavailable";
  }

  let disabledReason: string | null = null;
  if (!canRunSync) {
    disabledReason = "You can view sync status but not start a sync.";
  } else if (isSyncRunning) {
    disabledReason = "Manual runs are disabled while a sync is already running.";
  }

  return (
    <>
      {confirmElements}
      {showHeader ? (
        <div className="content">
          <p className="is-size-7 has-text-weight-semibold psl-eyebrow">Admin</p>
          <h1>Scryfall sync</h1>
        </div>
      ) : null}

      <div className="box psl-tool-panel">
        <div className="level psl-admin-sync-command">
          <div className="level-left">
            <div>
              <p className="heading">Manual sync control</p>
              <p className="title is-5">
                {syncTitle}
              </p>
              {disabledReason ? (
                <p className="psl-admin-sync-help" id={disabledReasonId}>
                  {disabledReason}
                </p>
              ) : null}
              {status ? (
                <p className="psl-admin-sync-help">Mode: {formatSyncMode(status.syncMode)}</p>
              ) : null}
            </div>
          </div>
          <div className="level-right">
            <button
              aria-describedby={disabledReason ? disabledReasonId : undefined}
              className="button is-primary"
              disabled={!canRunSync || isLoading || isRunningSync || status === null || status.isRunning}
              onClick={handleRunSync}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={18} />
              <span>
                {isRunningSync ? "Running sync" : latestRunFailed(status) ? "Retry sync" : "Run sync"}
              </span>
            </button>
          </div>
        </div>
      </div>

      {isLoading ? (
        <p aria-label="Loading Scryfall sync status" aria-live="polite" className="psl-admin-status" role="status">
          Loading Scryfall sync status…
        </p>
      ) : null}
      {error ? <div className="notification is-warning is-light" role="alert">{error}</div> : null}
      {!isLoading && status ? <SyncRunDetails run={status.latestRun} /> : null}
    </>
  );
}

function SyncRunDetails({ run }: { run: ScryfallSyncRunSummary | null }) {
  if (run === null) {
    return (
      <article className="box psl-result-item psl-admin-sync-empty">
        <Clock3 aria-hidden="true" size={22} />
        <div>
          <h2 className="title is-5">No recorded sync runs</h2>
          <p className="subtitle is-6">Run a manual sync to populate Scryfall-backed card data.</p>
        </div>
      </article>
    );
  }

  const StatusIcon =
    run.status === "succeeded" ? CheckCircle2 : run.status === "failed" ? AlertTriangle : Clock3;

  return (
    <article className="box psl-result-item psl-admin-sync-run">
      <div>
        <div className="psl-admin-sync-run-title">
          <StatusIcon aria-hidden="true" size={22} />
          <h2 className="title is-5">{formatSyncStatus(run.status)}</h2>
          <span className={`psl-admin-status-badge ${statusBadgeClass(run.status)}`}>
            {formatSyncStatus(run.status)}
          </span>
        </div>
        <p className="subtitle is-6">
          Started {formatLogTime(run.startedAt)}
          {run.finishedAt ? ` - Finished ${formatLogTime(run.finishedAt)}` : ""}
        </p>
        {run.safeErrorSummary ? (
          <div className="notification is-warning is-light">{run.safeErrorSummary}</div>
        ) : null}
      </div>
      <div className="psl-sync-metrics">
        <span>{`${countLabel(run.setsSeenCount, "set")} seen`}</span>
        <span>{`${countLabel(run.setsUpsertedCount, "set")} updated`}</span>
        <span>{`${countLabel(run.setsFailedCount, "set")} failed`}</span>
        <span>{`${countLabel(run.cardsSeenCount, "card")} seen`}</span>
        <span>{`${countLabel(run.cardsUpsertedCount, "card")} updated`}</span>
        <span>{`${countLabel(run.cardsFailedCount, "card")} failed`}</span>
      </div>
    </article>
  );
}

function formatSyncMode(mode: string): string {
  if (mode === "manual") {
    return "Manual (Sync button only)";
  }
  if (mode === "worker") {
    return "Worker (syncs at startup and every 6 hours)";
  }
  return mode
    .split("_")
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function latestRunFailed(status: ScryfallSyncStatus | null): boolean {
  return status?.latestRun?.status === "failed";
}

function formatSyncStatus(status: ScryfallSyncRunSummary["status"]): string {
  return status
    .split("_")
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ");
}

function statusBadgeClass(status: ScryfallSyncRunSummary["status"]): string {
  if (status === "succeeded") {
    return "is-success";
  }
  if (status === "failed") {
    return "is-danger";
  }
  if (status === "running") {
    return "is-info";
  }
  return "is-warning";
}

function safeAdminError(error: unknown): string {
  if (error instanceof ApiClientError) {
    return error.userMessage;
  }
  return "We could not load Scryfall sync status.";
}
