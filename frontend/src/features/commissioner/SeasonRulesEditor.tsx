import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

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
  // A third column beside the text and its preview.
  children?: ReactNode;
  // The season being edited, left out of "Copy rules from".
  excludeSeasonId?: string;
  onChange: (rulesText: string) => void;
  // The part's heading, given "Copy rules from" to place in it; null when read-only.
  renderHead: (copyRulesFrom: ReactNode) => ReactNode;
  readOnly?: boolean;
  value: string;
}

// The rules text box beside its live preview, with "Copy rules from" for the heading. Saving is up to the caller.
export function SeasonRulesEditor({
  children,
  excludeSeasonId,
  onChange,
  renderHead,
  readOnly = false,
  value
}: SeasonRulesEditorProps) {
  const [copySources, setCopySources] = useState<SeasonRulesCopySource[] | null>(null);
  const [pendingCopy, setPendingCopy] = useState<SeasonRulesCopySource | null>(null);
  const [isCopying, setIsCopying] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const helpId = useId();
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
      setCopyError(safeSeasonError(caught, "The seasons with saved rules couldn't be loaded."));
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
    <>
      {renderHead(
        readOnly ? null : (
          <div
            className="psl-filter-dropdown psl-commissioner-copy-rules"
            onKeyDown={(event) => {
              if (event.key === "Escape" && copySources !== null) {
                setCopySources(null);
                copyButtonRef.current?.focus();
              }
            }}
          >
            <button
              aria-expanded={copySources !== null}
              className="button is-small"
              disabled={isCopying}
              onClick={() => void toggleCopySources()}
              ref={copyButtonRef}
              type="button"
            >
              <span>Copy rules from</span>
              <ChevronDown aria-hidden="true" size={14} />
            </button>
            {copySources ? (
              <div className="psl-filter-dropdown-menu">
                {copySources.length === 0 ? (
                  <p className="psl-filter-empty">None of the other seasons you manage have saved rules.</p>
                ) : (
                  <ul aria-label="Seasons with saved rules">
                    {copySources.map((source) => (
                      <li key={source.id}>
                        <button
                          className="psl-active-deck-menu-item"
                          disabled={isCopying}
                          onClick={() => chooseCopySource(source)}
                          type="button"
                        >
                          {source.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        )
      )}
      {copyError ? (
        <p className="psl-match-inline is-error" role="alert">
          {copyError}
        </p>
      ) : null}
      <div className={`psl-commissioner-rules${children ? " has-aside" : ""}`}>
        <div>
          {children ? <p className="psl-season-kicker">Rules text</p> : null}
          <textarea
            aria-describedby={helpId}
            aria-label="Rules text"
            className="textarea"
            maxLength={SEASON_RULES_MAX_LENGTH}
            onChange={(event) => onChange(event.target.value)}
            // Read-only while copied rules load, so the copy can't overwrite newer typing.
            readOnly={readOnly || isCopying}
            value={value}
          />
          <p className="help" id={helpId}>
            {`${value.length.toLocaleString("en-US")} of ${SEASON_RULES_MAX_LENGTH.toLocaleString(
              "en-US"
            )} characters. Use # or ## for headings, - for bullets and **bold** text.`}
          </p>
        </div>
        <section aria-label="Rules preview" className="content">
          <p className="psl-season-kicker">Preview</p>
          {value.trim() ? <SeasonRulesMarkdown text={value} /> : <p>No rules written yet.</p>}
        </section>
        {children}
      </div>
      <ConfirmationDialog
        actions={
          <>
            <button className="button" onClick={() => setPendingCopy(null)} type="button">
              Cancel
            </button>
            <button
              className="button is-danger"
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
    </>
  );
}

// When the rules were saved elsewhere, the editor keeps what was typed and this swaps in the saved copy (AID-980, #969).
export function UseSavedRulesButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="button is-small" onClick={onClick} type="button">
      Use the saved rules
    </button>
  );
}
