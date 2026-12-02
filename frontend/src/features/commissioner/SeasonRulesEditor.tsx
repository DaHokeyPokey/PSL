import { Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  listSeasonRulesCopySources,
  loadCurrentSeasonRulesText,
  type SeasonRulesCopySource
} from "../../api/seasons";
import { ConfirmationDialog } from "../../components/ConfirmationDialog";
import { safeSeasonError } from "../seasons/seasonErrors";
import { SeasonRulesMarkdown } from "../seasons/SeasonRulesMarkdown";

// Matches the server's limit on a season's rules text.
const SEASON_RULES_MAX_LENGTH = 20_000;

interface SeasonRulesEditorProps {
  // The season being edited, left out of "Copy rules from".
  excludeSeasonId?: string;
  onChange: (rulesText: string) => void;
  readOnly?: boolean;
  value: string;
}

// The rules text box with its live preview and "Copy rules from". Saving is up to the caller.
export function SeasonRulesEditor({
  excludeSeasonId,
  onChange,
  readOnly = false,
  value
}: SeasonRulesEditorProps) {
  const [copySources, setCopySources] = useState<SeasonRulesCopySource[] | null>(null);
  const [pendingCopy, setPendingCopy] = useState<SeasonRulesCopySource | null>(null);
  const [isCopying, setIsCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const latestValueRef = useRef(value);
  const isMountedRef = useRef(false);

  useEffect(() => {
    latestValueRef.current = value;
  });

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  async function toggleCopySources() {
    if (copySources !== null) {
      setCopySources(null);
      return;
    }
    setCopyError(null);
    try {
      setCopySources(await listSeasonRulesCopySources(excludeSeasonId));
    } catch (caught) {
      setCopyError(safeSeasonError(caught, "We could not load the seasons with saved rules."));
    }
  }

  function chooseCopySource(source: SeasonRulesCopySource) {
    if (value.trim() === "") {
      void copyRules(source);
    } else {
      setPendingCopy(source);
    }
  }

  async function copyRules(source: SeasonRulesCopySource) {
    const valueAtStart = value;
    setPendingCopy(null);
    setIsCopying(true);
    setCopyError(null);
    try {
      const copiedText = await loadCurrentSeasonRulesText(source.id);
      if (!isMountedRef.current) {
        return;
      }
      // Anything that changed the text meanwhile (a restore, another draft) wins over the copy.
      if (latestValueRef.current === valueAtStart) {
        onChange(copiedText);
      }
      setCopySources(null);
    } catch (caught) {
      if (isMountedRef.current) {
        setCopyError(safeSeasonError(caught, "We could not copy those rules."));
      }
    } finally {
      if (isMountedRef.current) {
        setIsCopying(false);
      }
    }
  }

  return (
    <div className="psl-season-rules-editor">
      <div className="field">
        <span className="label">Rules text</span>
        <div className="control">
          <textarea
            aria-label="Rules text"
            className="textarea"
            maxLength={SEASON_RULES_MAX_LENGTH}
            onChange={(event) => onChange(event.target.value)}
            // Read-only while copied rules load, so the copy can't overwrite newer typing.
            readOnly={readOnly || isCopying}
            rows={14}
            value={value}
          />
        </div>
        <p className="help">
          {`${value.length.toLocaleString("en-US")} of ${SEASON_RULES_MAX_LENGTH.toLocaleString(
            "en-US"
          )} characters. Use # or ## for headings, - for bullets and **bold** text.`}
        </p>
      </div>
      {readOnly ? null : (
        <div className="field">
          <button
            aria-expanded={copySources !== null}
            className="button is-small psl-vault-action-button"
            disabled={isCopying}
            onClick={() => void toggleCopySources()}
            type="button"
          >
            <Copy aria-hidden="true" size={15} />
            <span>Copy rules from</span>
          </button>
          {copySources?.length === 0 ? (
            <p className="help">None of the other seasons you manage have saved rules.</p>
          ) : null}
          {copySources && copySources.length > 0 ? (
            <ul aria-label="Seasons with saved rules" className="buttons">
              {copySources.map((source) => (
                <li key={source.id}>
                  <button
                    className="button is-small psl-vault-action-button"
                    disabled={isCopying}
                    onClick={() => chooseCopySource(source)}
                    type="button"
                  >
                    {source.name}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {copyError ? (
            <p className="help is-danger" role="alert">
              {copyError}
            </p>
          ) : null}
        </div>
      )}
      <section aria-label="Rules preview" className="content">
        <p className="heading">Preview</p>
        {value.trim() ? <SeasonRulesMarkdown text={value} /> : <p>No rules written yet.</p>}
      </section>
      <ConfirmationDialog
        actions={
          <>
            <button className="button psl-vault-action-button" onClick={() => setPendingCopy(null)} type="button">
              Cancel
            </button>
            <button
              className="button psl-vault-action-button"
              onClick={() => pendingCopy && void copyRules(pendingCopy)}
              type="button"
            >
              Replace
            </button>
          </>
        }
        closeAriaLabel="Close copy rules confirmation"
        headingId="copy-season-rules-dialog-heading"
        isOpen={pendingCopy !== null}
        onClose={() => setPendingCopy(null)}
        title="Copy rules"
      >
        <p>{`Replace the current rules text with ${pendingCopy?.name ?? "that season"}'s rules?`}</p>
      </ConfirmationDialog>
    </div>
  );
}
