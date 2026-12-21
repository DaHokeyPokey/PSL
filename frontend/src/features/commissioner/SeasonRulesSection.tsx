import { Save } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { useAuthSession } from "../../app/AuthSessionContext";
import { formatLocalDate, formatLogTime } from "../../app/formatTime";
import {
  answerOpenerRequest,
  askOpener,
  OPENER_UNREACHABLE,
  openViewerWindow,
  PAGE_ID,
  useAnnouncements,
  ViewerWindowFrame,
  WindowBlockedNote
} from "../../app/viewerWindows";
import { ToastNotification } from "../../components/ToastNotification";
import { useConfirmAction } from "../../components/useConfirmAction";
import { useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { safeSeasonError, safeSeasonWindowError } from "../seasons/seasonErrors";
import { SeasonRulesMarkdown } from "../seasons/SeasonRulesMarkdown";
import { SeasonRulesEditor } from "./SeasonRulesEditor";
import { canEditSeasonRules, canManageSeason, isAdminSession } from "./seasonPermissions";

interface ViewedVersion {
  rulesText: string;
  version: SeasonRulesVersion;
  // The pop-up stands in for a window the browser blocked.
  windowBlocked: boolean;
}

// The commissioner portal's Rules section for one season: edit, preview, save, and past versions.
export function SeasonRulesSection({
  onSeasonLoaded,
  seasonId
}: {
  onSeasonLoaded: (season: SeasonDetail) => void;
  seasonId: string;
}) {
  const [season, setSeason] = useState<SeasonDetail | null>(null);
  const [savedRules, setSavedRules] = useState<SeasonRulesState | null>(null);
  const [rulesText, setRulesText] = useState("");
  // Null until the history first loads.
  const [versions, setVersions] = useState<SeasonRulesVersion[] | null>(null);
  const [viewedVersion, setViewedVersion] = useState<ViewedVersion | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  // Only the newest history refresh may set the list; an older one can answer last.
  const historyRequestRef = useRef(0);
  // The editor each version window asked about, by its query's id: its text and whether it was saved (#755).
  const askedDraftsRef = useRef(new Map<string, { dirty: boolean; rulesText: string }>());
  const session = useAuthSession();
  // Only the season's commissioners and admins can list its rules' versions; saving also needs Season settings write.
  // Everyone else reads the rules (#728).
  const canManage = season !== null && canManageSeason(season, isAdminSession(session));
  const canEdit = season !== null && canEditSeasonRules(season, session);
  const isArchived = season?.status === "archived";
  const isUnchanged = rulesText === (savedRules?.rulesText ?? "");
  const { confirmAction, confirmElements, showSuccess } = useConfirmAction();
  const leaveWarning = useUnsavedChangesWarning(savedRules !== null && !isArchived && !isUnchanged, "the season rules");

  useEffect(() => {
    let isMounted = true;
    void loadSeason(seasonId)
      .then((loadedSeason) => {
        if (isMounted) {
          setSeason(loadedSeason);
          setSavedRules(loadedSeason);
          setRulesText(loadedSeason.rulesText ?? "");
          onSeasonLoaded(loadedSeason);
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
  }, [onSeasonLoaded, seasonId]);

  // Apart from the rules, so a slow or failed history never hides them (#728).
  const refreshVersions = useCallback(async () => {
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
  }, [seasonId]);

  useEffect(() => {
    if (canManage) {
      void refreshVersions();
    }
  }, [canManage, refreshVersions]);

  // Saving confirms first; an error stays in the confirm step (#361).
  function handleSave() {
    confirmAction({
      confirmLabel: "Save rules",
      message: `Save the rules for ${season?.name ?? "this season"}?`,
      run: saveRules,
      title: "Save season rules"
    });
  }

  async function saveRules() {
    setIsSaving(true);
    setError(null);
    setSuccess(null);
    try {
      setSavedRules(await saveSeasonRules(seasonId, rulesText));
      // A new saved baseline changes what every earlier answer said about unsaved edits: windows ask again.
      askedDraftsRef.current.clear();
      setSuccess("Rules saved.");
    } catch (caught) {
      throw new Error(safeSeasonError(caught, "We could not save the rules."));
    } finally {
      setIsSaving(false);
    }
    // Separate from the save, and not awaited so the dialog closes: a failed refresh doesn't mean the rules weren't saved.
    void refreshVersions();
    return null;
  }

  // A version's own Restore, from its window: only for this page and this season. The window asked first and closes
  // once this page answers, so this page says it worked (#361, #755). It also asks whether the editor has unsaved
  // changes, so its confirm can warn about them as the in-page restore does.
  // Only loaded, editable rules take a version: this section can mount again on the same page, still loading (#755).
  const canTakeVersion = canEdit && savedRules !== null && !isArchived;
  useAnnouncements((message) => {
    if (message.type === "rules-editor-query" && message.pageId === PAGE_ID && message.seasonId === seasonId) {
      if (!canTakeVersion || !message.requestId) {
        answerOpenerRequest(message);
        return;
      }
      // The query's id names the editor as it is now; the window's restore sends it back.
      askedDraftsRef.current.set(message.requestId, { dirty: !isUnchanged, rulesText });
      answerOpenerRequest(message, { dirty: !isUnchanged, draftId: message.requestId });
    }
    if (message.type === "rules-version-restore" && message.pageId === PAGE_ID && message.seasonId === seasonId) {
      const askedDraft = message.draftId === undefined ? undefined : askedDraftsRef.current.get(message.draftId);
      // Typing or saving since the window asked, or a restore already taken, refuses it: the window asks again (#755).
      if (
        !canTakeVersion ||
        message.draftId === undefined ||
        askedDraft === undefined ||
        askedDraft.rulesText !== rulesText ||
        askedDraft.dirty !== !isUnchanged
      ) {
        answerOpenerRequest(message, { refused: true });
        return;
      }
      askedDraftsRef.current.delete(message.draftId);
      setRulesText(message.rulesText);
      showSuccess(RULES_VERSION_RESTORED);
      answerOpenerRequest(message);
    }
  });

  // Its own window (#475); the in-page pop-up when the browser blocks it or the screen is narrow.
  async function viewVersion(version: SeasonRulesVersion) {
    const outcome = openViewerWindow(
      "rules-version",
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

  // Restore replaces the editor's text, so it asks first, as a discard when the editor has unsaved changes (#361).
  function restoreViewedVersion() {
    if (viewedVersion) {
      confirmAction({
        confirmLabel: "Restore",
        danger: !isUnchanged,
        message: `Replace the current rules text with the version from ${formatLogTime(
          viewedVersion.version.createdAt
        )}? Save rules to keep it.`,
        run: () => {
          setRulesText(viewedVersion.rulesText);
          setViewedVersion(null);
        },
        success: RULES_VERSION_RESTORED,
        title: "Restore rules version"
      });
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
          {!canManage ? (
            <p className="help">Only this season's commissioners or an admin can edit its rules.</p>
          ) : isArchived ? (
            <p>Archived season rules are read-only.</p>
          ) : !canEdit ? (
            <p className="help">You don't have permission to edit this season's rules.</p>
          ) : (
            <div className="buttons">
              <button
                className="button psl-vault-action-button"
                disabled={isSaving || isUnchanged}
                onClick={handleSave}
                type="button"
              >
                <Save aria-hidden="true" size={16} />
                <span>{isSaving ? "Saving" : "Save rules"}</span>
              </button>
            </div>
          )}
          {canEdit ? (
            <SeasonRulesEditor
              excludeSeasonId={seasonId}
              onChange={setRulesText}
              readOnly={isArchived}
              value={rulesText}
            />
          ) : (
            <RulesText empty="No rules written yet." rulesText={rulesText} />
          )}
          {canManage ? (
            <section aria-label="Version history">
              <h3 className="title is-6">Version history</h3>
              {historyError ? <p className="help is-danger">{historyError}</p> : null}
              {versions === null ? (
                historyError ? null : <p role="status">Loading version history…</p>
              ) : versions.length === 0 ? (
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
          ) : null}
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
              <RulesText rulesText={viewedVersion.rulesText} />
            </section>
            <footer className="modal-card-foot buttons">
              {isArchived || !canEdit ? null : (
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
      {/* After the version pop-up, so the Restore step opens over it. */}
      {confirmElements}
      {/* Last, so Back or a link opens it over the version pop-up or a confirm step (#361). */}
      {leaveWarning}
    </div>
  );
}

const RULES_VERSION_RESTORED = "Rules version restored. Save rules to keep this.";
const EDITOR_NOT_READY =
  "The editor that opened this window isn't ready for a version. Try again once it shows the season's rules.";
const EDITOR_CHANGED = "The editor that opened this window changed.";

// Rules shown as text, not edited; `empty` says what no text means.
function RulesText({ empty = "This version has no rules text.", rulesText }: { empty?: string; rulesText: string }) {
  return (
    <div className="content">
      {rulesText.trim() ? <SeasonRulesMarkdown text={rulesText} /> : <p>{empty}</p>}
    </div>
  );
}

// A saved rules version in its own window (#475). Restore hands the text to the Rules section that opened it.
export function SeasonRulesVersionWindow() {
  const { seasonId, versionId } = useParams();
  const [searchParams] = useSearchParams();
  const openerId = searchParams.get("opener");
  const [viewed, setViewed] = useState<{ rulesText: string; season: SeasonDetail; version: SeasonRulesVersion } | null>(
    null
  );
  const session = useAuthSession();
  const [error, setError] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const { confirmAction, confirmElements } = useConfirmAction();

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
            setViewed({ rulesText, season, version });
          } else {
            setError("We could not load that version.");
          }
        }
      })
      .catch((caught: unknown) => {
        if (isMounted) {
          setError(safeSeasonWindowError(caught, "We could not load that version."));
        }
      });
    return () => {
      isMounted = false;
    };
  }, [seasonId, versionId]);

  // Asks the editor that opened the window about unsaved changes, then confirms, in red over them as the in-page
  // restore does. The window closes only once that page answers that it took the text; otherwise it stays (#361, #755).
  async function restore() {
    if (!viewed || !openerId || !seasonId) {
      return;
    }
    const { rulesText } = viewed;
    const unreachable = `${OPENER_UNREACHABLE} Restore this version from there.`;
    // The editor's answer, or what to say when it can't take a version.
    const askEditor = async (): Promise<{ dirty: boolean; draftId: string } | string> => {
      const editor = await askOpener({ pageId: openerId, seasonId, type: "rules-editor-query" });
      if (!editor) {
        return unreachable;
      }
      return editor.draftId ? { dirty: editor.dirty === true, draftId: editor.draftId } : EDITOR_NOT_READY;
    };
    // The confirm is bound to the editor it asked about: a changed editor refuses it, and the window asks again.
    const confirmRestore = (editor: { dirty: boolean; draftId: string }, hasChanged: boolean) => {
      const question = editor.dirty
        ? "Replace the rules text in the editor that opened this window with this version? Its unsaved changes are lost. Save rules there to keep this version."
        : "Replace the rules text in the editor that opened this window with this version? Save rules there to keep it.";
      confirmAction({
        confirmLabel: "Restore",
        danger: editor.dirty,
        message: hasChanged ? `${EDITOR_CHANGED} ${question}` : question,
        run: async () => {
          const reply = await askOpener({ draftId: editor.draftId, pageId: openerId, rulesText, seasonId, type: "rules-version-restore" });
          if (!reply) {
            throw new Error(unreachable);
          }
          if (reply.refused) {
            const fresh = await askEditor();
            if (typeof fresh === "string") {
              throw new Error(fresh);
            }
            confirmRestore(fresh, true);
            return null;
          }
          window.close();
          return null;
        },
        title: "Restore rules version"
      });
    };

    setRestoreError(null);
    setIsAsking(true);
    const editor = await askEditor();
    setIsAsking(false);
    if (typeof editor === "string") {
      setRestoreError(editor);
      return;
    }
    confirmRestore(editor, false);
  }

  return (
    <ViewerWindowFrame
      isLoading={viewed === null}
      loadError={error}
      title={viewed ? `Version from ${formatLogTime(viewed.version.createdAt)}` : "Rules version"}
    >
      {restoreError ? (
        <p className="notification is-warning is-light" role="alert">
          {restoreError}
        </p>
      ) : null}
      {viewed ? (
        <section className="box psl-playoff-rules-content">
          {/* The rules' headings start at h3, under the pop-up's h2 title; here this h2 takes its place (#684). */}
          <h2 className="is-sr-only">Season rules</h2>
          <RulesText rulesText={viewed.rulesText} />
          <div className="buttons">
            {/* Restore fills the editor that opened this window, so it needs one, which only users who can save have (#728). */}
            {viewed.season.status === "archived" || !canEditSeasonRules(viewed.season, session) || !openerId ? null : (
              <button className="button psl-vault-action-button" disabled={isAsking} onClick={() => void restore()} type="button">
                Restore
              </button>
            )}
            <button className="button psl-vault-action-button" onClick={() => window.close()} type="button">
              Close
            </button>
          </div>
        </section>
      ) : null}
      {confirmElements}
    </ViewerWindowFrame>
  );
}

