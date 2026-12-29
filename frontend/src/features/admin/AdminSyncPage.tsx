import { RefreshCw } from "lucide-react";
import { useEffect, useId, useState } from "react";

import {
  ScryfallSyncRunSummary,
  ScryfallSyncStatus,
  loadScryfallSyncStatus,
  triggerScryfallSync
} from "../../api/admin";
import { useAuthSession } from "../../app/AuthSessionContext";
import { countLabel, formatCount } from "../../app/formatCount";
import { formatLogTime, formatMatchMoment } from "../../app/formatTime";
import { canAccessAdminSection } from "../../auth/permissions";
import { DisabledReason } from "../../components/DisabledReason";
import { useConfirmAction } from "../../components/useConfirmAction";
import { safeSeasonError } from "../seasons/seasonErrors";
import { formatAdminDay, formatStatusLabel } from "./adminFormat";
import type { ReportAdminHint } from "./AdminPortalPage";

const SYNC_STATUS_ERROR = "We could not load Scryfall sync status.";
const SYNC_STATUS_POLL_MS = 5000;

const RUN_CHIP_TONES: Partial<Record<ScryfallSyncRunSummary["status"], string>> = {
  failed: "is-bad",
  running: "is-wait",
  succeeded: "is-done"
};

// The rail's hint: the day the latest run finished, or started while it runs.
export function latestSyncDay(status: ScryfallSyncStatus): string | undefined {
  const run = status.latestRun;
  return run ? formatAdminDay(run.finishedAt ?? run.startedAt) : undefined;
}

export function AdminSyncPanel({ onHint }: { onHint: ReportAdminHint }) {
  const session = useAuthSession();
  const user = session.status === "authenticated" ? session.user : null;
  const canViewSync = canAccessAdminSection(user, "scryfall-sync");
  const canRunSync = canAccessAdminSection(user, "scryfall-sync", "write");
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
          setError(safeSeasonError(caught, SYNC_STATUS_ERROR));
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

  useEffect(() => {
    if (status) {
      onHint({ syncDay: latestSyncDay(status) });
    }
  }, [onHint, status]);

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
            setError(safeSeasonError(caught, SYNC_STATUS_ERROR));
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
          throw new Error(safeSeasonError(caught, "We could not start the card sync. Try again."));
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

  // One state at a time: a failed first load is "Status unavailable"; a failed recheck keeps the last known state.
  let syncTitle = "Loading status";
  let tone: "ok" | "warn" | null = null;
  if (!isLoading && status) {
    syncTitle = status.isRunning ? "Sync running" : "Ready";
    tone = status.isRunning ? "warn" : "ok";
  } else if (!isLoading && error) {
    syncTitle = "Status unavailable";
  }

  let disabledReason: string | null = null;
  if (!canRunSync) {
    disabledReason = "You can view sync status but not start a sync.";
  } else if (isSyncRunning) {
    disabledReason = "A sync is already running.";
  }

  return (
    <>
      {confirmElements}
      <article className="box psl-season-panel psl-admin-sync">
        <div className="psl-season-panel-head">
          {tone ? <span aria-hidden="true" className={`psl-admin-dot is-${tone}`} /> : null}
          <h3 className="psl-season-panel-title">{syncTitle}</h3>
          {status ? <SyncMode mode={status.syncMode} /> : null}
          <span className="psl-admin-head-spacer" />
          <button
            aria-describedby={disabledReason ? disabledReasonId : undefined}
            className="button is-primary"
            disabled={!canRunSync || isLoading || isRunningSync || status === null || status.isRunning}
            onClick={handleRunSync}
            type="button"
          >
            <RefreshCw aria-hidden="true" size={16} />
            <span>
              {isRunningSync ? "Running sync" : latestRunFailed(status) ? "Retry sync" : "Run sync"}
            </span>
          </button>
        </div>
        {disabledReason ? <DisabledReason id={disabledReasonId} reason={disabledReason} /> : null}

        {isLoading ? (
          <p aria-label="Loading Scryfall sync status" aria-live="polite" className="psl-admin-status" role="status">
            Loading Scryfall sync status…
          </p>
        ) : null}
        {error ? <div className="notification is-warning is-light" role="alert">{error}</div> : null}
        {!isLoading && status ? <SyncRunDetails run={status.latestRun} /> : null}
      </article>
    </>
  );
}

// The mode in its own label, in plain words: the API sends only the mode, so the schedule is the page's own text.
function SyncMode({ mode }: { mode: string }) {
  const [label, detail] =
    mode === "manual"
      ? ["Manual", "runs only from this button"]
      : mode === "worker"
        ? ["Automatic", "syncs at startup and every 6 hours"]
        : [formatStatusLabel(mode), null];
  return (
    <p className="psl-season-panel-note psl-admin-sync-mode">
      <strong>{label}</strong>
      {detail ? `: ${detail}` : null}
    </p>
  );
}

function SyncRunDetails({ run }: { run: ScryfallSyncRunSummary | null }) {
  if (run === null) {
    return (
      <div className="psl-admin-block">
        <h4 className="psl-admin-cap">Latest run</h4>
        <p className="psl-admin-run-line">
          <span className="psl-season-status is-flat">Never run</span>
          <span>
            <span className="psl-admin-run-empty">No recorded sync runs</span>
            {" · "}
            <span>Run a manual sync to populate Scryfall-backed card data.</span>
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className="psl-admin-block">
      <h4 className="psl-admin-cap">Latest run</h4>
      <p className="psl-admin-run-line">
        <span className={`psl-season-status is-flat ${RUN_CHIP_TONES[run.status] ?? ""}`.trim()}>
          {formatStatusLabel(run.status)}
        </span>
        <span>
          {formatLogTime(run.startedAt)}
          {run.finishedAt ? ` · finished ${formatMatchMoment(run.finishedAt, "time")}` : ""}
        </span>
      </p>
      {run.safeErrorSummary ? (
        <div className="notification is-warning is-light">{run.safeErrorSummary}</div>
      ) : null}
      <div className="psl-admin-tiles is-flush">
        <div className="psl-admin-tile">
          <small>Sets seen · updated · failed</small>
          <b>{[run.setsSeenCount, run.setsUpsertedCount, run.setsFailedCount].map(formatCount).join(" · ")}</b>
        </div>
        <div className="psl-admin-tile">
          <small>Cards seen · updated · failed</small>
          <b>{[run.cardsSeenCount, run.cardsUpsertedCount, run.cardsFailedCount].map(formatCount).join(" · ")}</b>
        </div>
        {run.finishedAt ? (
          <div className="psl-admin-tile">
            <small>Took</small>
            <b className="is-small">{formatRunLength(run.startedAt, run.finishedAt)}</b>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function formatRunLength(startedAt: string, finishedAt: string): string {
  const minutes = Math.floor((Date.parse(finishedAt) - Date.parse(startedAt)) / 60_000);
  if (Number.isNaN(minutes)) {
    return "Unknown";
  }
  return minutes < 1 ? "Under 1 minute" : countLabel(minutes, "minute");
}

function latestRunFailed(status: ScryfallSyncStatus | null): boolean {
  return status?.latestRun?.status === "failed";
}
