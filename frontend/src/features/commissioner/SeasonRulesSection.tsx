import { Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";

import {
  listSeasonRulesVersions,
  loadSeason,
  loadSeasonRulesVersionText,
  saveSeasonRules,
  type SeasonDetail,
  type SeasonRulesState,
  type SeasonRulesVersion
} from "../../api/seasons";
import { formatLocalDate, formatLogTime } from "../../app/formatTime";
import {
  announce,
  OPENER_UNREACHABLE,
  openViewerWindow,
  PAGE_ID,
  useAnnouncements,
  ViewerWindowFrame,
  WindowBlockedNote
} from "../../app/viewerWindows";
import { ToastNotification } from "../../components/ToastNotification";
import { safeSeasonError } from "../seasons/seasonErrors";
import { SeasonRulesMarkdown } from "../seasons/SeasonRulesMarkdown";
import { SeasonRulesEditor } from "./SeasonRulesEditor";

interface ViewedVersion {
  rulesText: string;
  version: SeasonRulesVersion;
  // The pop-up stands in for a window the browser blocked.
  windowBlocked: boolean;
}

// The commissioner portal's Rules section for one season: edit, preview, save, and past versions.
export function SeasonRulesSection({ seasonId }: { seasonId: string }) {
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [savedRules, setSavedRules] = useState<SeasonRulesState | null>(null);
  const [rulesText, setRulesText] = useState("");
  const [versions, setVersions] = useState<SeasonRulesVersion[]>([]);
  const [viewedVersion, setViewedVersion] = useState<ViewedVersion | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  // Only the newest history refresh may set the list; an older one can answer last.
  const historyRequestRef = useRef(0);
  const isArchived = season?.status === "archived";
  const isUnchanged = rulesText === (savedRules?.rulesText ?? "");

  useEffect(() => {
    let isMounted = true;
    void Promise.all([loadSeason(seasonId), listSeasonRulesVersions(seasonId)])
      .then(([loadedSeason, loadedVersions]) => {
        if (isMounted) {
          setSeason(loadedSeason);
          setSavedRules(loadedSeason);
          setRulesText(loadedSeason.rulesText ?? "");
          setVersions(loadedVersions);
        }
      })
      .catch((caught) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load this season's rules."));
        }
      });

    return () => {
      isMounted = false;
    };
  }, [seasonId]);

  async function handleSave() {
    setIsSaving(true);
    setError(null);
    setSuccess(null);
    try {
      setSavedRules(await saveSeasonRules(seasonId, rulesText));
      setSuccess("Rules saved.");
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not save the rules."));
      return;
    } finally {
      setIsSaving(false);
    }
    // Separate from the save: a failed refresh doesn't mean the rules weren't saved.
    historyRequestRef.current += 1;
    const historyRequest = historyRequestRef.current;
    try {
      const refreshedVersions = await listSeasonRulesVersions(seasonId);
      if (historyRequest === historyRequestRef.current) {
        setVersions(refreshedVersions);
        setHistoryError(null);
      }
    } catch {
      if (historyRequest === historyRequestRef.current) {
        setHistoryError("Version history could not be refreshed.");
      }
    }
  }

  // A version's own Restore, from its window: only for this page and this season.
  useAnnouncements((message) => {
    if (message.type === "rules-version-restore" && message.pageId === PAGE_ID && message.seasonId === seasonId) {
      setRulesText(message.rulesText);
    }
  });

  // Its own window (#475); the in-page pop-up when the browser blocks it or the screen is narrow.
  async function viewVersion(version: SeasonRulesVersion) {
    const outcome = openViewerWindow(
      "rules",
      `/window/seasons/${encodeURIComponent(seasonId)}/rules/versions/${encodeURIComponent(version.id)}?opener=${PAGE_ID}`
    );
    if (outcome === "window") {
      return;
    }
    setError(null);
    try {
      setViewedVersion({
        rulesText: await loadSeasonRulesVersionText(seasonId, version.id),
        version,
        windowBlocked: outcome === "blocked"
      });
    } catch (caught) {
      setError(safeSeasonError(caught, "We could not load that version."));
    }
  }

  function restoreViewedVersion() {
    if (viewedVersion) {
      setRulesText(viewedVersion.rulesText);
      setViewedVersion(null);
    }
  }

  return (
    <div className="psl-commissioner-panel">
      {success ? (
        <ToastNotification onDismiss={() => setSuccess(null)} tone="success">
          {success}
        </ToastNotification>
      ) : null}
      <p className="heading">Season rules</p>
      <h2 className="title is-4">{season ? `${season.name} rules` : "Season rules"}</h2>
      {savedRules?.rulesUpdatedAt ? (
        <p>
          {`Last updated ${formatLocalDate(savedRules.rulesUpdatedAt)} by ${
            savedRules.rulesUpdatedByName ?? "a commissioner"
          }`}
        </p>
      ) : null}
      {error ? (
        <div className="notification is-danger is-light" role="alert">
          {error}
        </div>
      ) : null}
      {season === null ? (
        error ? null : <p role="status">Loading season rules…</p>
      ) : (
        <>
          {isArchived ? (
            <p>Archived season rules are read-only.</p>
          ) : (
            <div className="buttons">
              <button
                className="button psl-vault-action-button"
                disabled={isSaving || isUnchanged}
                onClick={() => void handleSave()}
                type="button"
              >
                <Save aria-hidden="true" size={16} />
                <span>{isSaving ? "Saving" : "Save rules"}</span>
              </button>
            </div>
          )}
          <SeasonRulesEditor
            excludeSeasonId={seasonId}
            onChange={setRulesText}
            readOnly={isArchived}
            value={rulesText}
          />
          <section aria-label="Version history">
            <h3 className="title is-6">Version history</h3>
            {historyError ? <p className="help is-danger">{historyError}</p> : null}
            {versions.length === 0 ? (
              <p>No saved versions yet.</p>
            ) : (
              <ul>
                {versions.map((version) => (
                  <li key={version.id}>
                    <span>{`${formatLogTime(version.createdAt)} by ${
                      version.createdByName ?? "a commissioner"
                    }`}</span>{" "}
                    <button
                      className="button is-small psl-vault-action-button"
                      onClick={() => void viewVersion(version)}
                      type="button"
                    >
                      View
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
      {viewedVersion ? (
        <div className="modal is-active">
          <button
            aria-label="Close rules version"
            className="modal-background psl-modal-background-button"
            onClick={() => setViewedVersion(null)}
            type="button"
          />
          <div
            aria-labelledby="season-rules-version-heading"
            aria-modal="true"
            className="modal-card psl-playoff-rules-modal"
            role="dialog"
          >
            <header className="modal-card-head psl-card-modal-head">
              <h2 className="modal-card-title" id="season-rules-version-heading">
                {`Version from ${formatLogTime(viewedVersion.version.createdAt)}`}
              </h2>
            </header>
            <section className="modal-card-body psl-playoff-rules-content">
              {viewedVersion.windowBlocked ? <WindowBlockedNote /> : null}
              <RulesVersionText rulesText={viewedVersion.rulesText} />
            </section>
            <footer className="modal-card-foot buttons">
              {isArchived ? null : (
                <button className="button psl-vault-action-button" onClick={restoreViewedVersion} type="button">
                  Restore
                </button>
              )}
              <button className="button psl-vault-action-button" onClick={() => setViewedVersion(null)} type="button">
                Close
              </button>
            </footer>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function RulesVersionText({ rulesText }: { rulesText: string }) {
  return (
    <div className="content">
      {rulesText.trim() ? <SeasonRulesMarkdown text={rulesText} /> : <p>This version has no rules text.</p>}
    </div>
  );
}

// A saved rules version in its own window (#475). Restore hands the text to the Rules section that opened it.
export function SeasonRulesVersionWindow() {
  const { seasonId, versionId } = useParams();
  const [searchParams] = useSearchParams();
  const openerId = searchParams.get("opener");
  const [viewed, setViewed] = useState<{ isArchived: boolean; rulesText: string; version: SeasonRulesVersion } | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  useEffect(() => {
    if (!seasonId || !versionId) {
      return;
    }
    let isMounted = true;
    Promise.all([loadSeason(seasonId), listSeasonRulesVersions(seasonId), loadSeasonRulesVersionText(seasonId, versionId)])
      .then(([season, versions, rulesText]) => {
        const version = versions.find((item) => item.id === versionId);
        if (isMounted) {
          if (version) {
            setViewed({ isArchived: season.status === "archived", rulesText, version });
          } else {
            setError("We could not load that version.");
          }
        }
      })
      .catch((caught: unknown) => {
        if (isMounted) {
          setError(safeSeasonError(caught, "We could not load that version."));
        }
      });
    return () => {
      isMounted = false;
    };
  }, [seasonId, versionId]);

  function restore() {
    if (viewed && openerId && seasonId) {
      if (!announce({ pageId: openerId, rulesText: viewed.rulesText, seasonId, type: "rules-version-restore" })) {
        setRestoreError(`${OPENER_UNREACHABLE} Restore this version from there.`);
        return;
      }
      window.close();
    }
  }

  return (
    <ViewerWindowFrame
      isLoading={viewed === null}
      loadError={error}
      title={viewed ? `Version from ${formatLogTime(viewed.version.createdAt)}` : "Rules version"}
    >
      {viewed ? (
        <section className="box psl-playoff-rules-content">
          {restoreError ? (
            <p className="notification is-warning is-light" role="alert">
              {restoreError}
            </p>
          ) : null}
          <RulesVersionText rulesText={viewed.rulesText} />
          <div className="buttons">
            {/* Restore fills the editor that opened this window, so it needs one. */}
            {viewed.isArchived || !openerId ? null : (
              <button className="button psl-vault-action-button" onClick={restore} type="button">
                Restore
              </button>
            )}
            <button className="button psl-vault-action-button" onClick={() => window.close()} type="button">
              Close
            </button>
          </div>
        </section>
      ) : null}
    </ViewerWindowFrame>
  );
}

