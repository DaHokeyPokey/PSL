import { Fragment, type ReactNode } from "react";

type RulesBlock =
  | { kind: "heading"; isSubheading: boolean; level: 3 | 4; text: string }
  | { kind: "list"; items: string[] }
  | { kind: "paragraph"; lines: string[] };

// The small Markdown subset season rules use: "#" and "##" headings, "-" bullets, **bold**, and
// blank lines between paragraphs. It builds React elements only, so HTML in the text stays text.
export function SeasonRulesMarkdown({ text }: { text: string }) {
  return <>{parseRulesBlocks(text).map(renderBlock)}</>;
}

export function hasSavedRules(rulesText: string | null): rulesText is string {
  return rulesText !== null && rulesText.trim() !== "";
}


function parseRulesBlocks(text: string): RulesBlock[] {
  const blocks: RulesBlock[] = [];
  let current: RulesBlock | null = null;
  // "##" is an h3 until a "#" heading has come, so rules that start at "##" skip no level (#684).
  let hasTopHeading = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    const heading = /^(#{1,2})\s+(.*)$/.exec(line);
    const bullet = /^-\s+(.*)$/.exec(line);
    if (line === "") {
      current = null;
    } else if (heading) {
      const isSubheading = heading[1].length === 2;
      hasTopHeading ||= !isSubheading;
      blocks.push({ kind: "heading", isSubheading, level: isSubheading && hasTopHeading ? 4 : 3, text: heading[2] });
      current = null;
    } else if (bullet) {
      if (current?.kind !== "list") {
        current = { kind: "list", items: [] };
        blocks.push(current);
      }
      current.items.push(bullet[1]);
    } else {
      if (current?.kind !== "paragraph") {
        current = { kind: "paragraph", lines: [] };
        blocks.push(current);
      }
      current.lines.push(line);
    }
  }
  return blocks;
}

function renderBlock(block: RulesBlock, index: number): ReactNode {
  if (block.kind === "heading") {
    const Heading = block.level === 3 ? "h3" : "h4";
    // A "##" that is an h3 keeps the h4 look.
    const className = block.level === 3 && block.isSubheading ? "psl-rules-subheading" : undefined;
    return (
      <Heading className={className} key={index}>
        {renderInline(block.text)}
      </Heading>
    );
  }
  if (block.kind === "list") {
    return (
      <ul key={index}>
        {block.items.map((item, itemIndex) => (
          <li key={itemIndex}>{renderInline(item)}</li>
        ))}
      </ul>
    );
  }
  return (
    <p key={index}>
      {block.lines.map((line, lineIndex) => (
        <Fragment key={lineIndex}>
          {lineIndex > 0 ? <br /> : null}
          {renderInline(line)}
        </Fragment>
      ))}
    </p>
  );
}

function renderInline(text: string): ReactNode[] {
  const parts = text.split("**");
  // An unpaired ** stays as typed.
  if (parts.length % 2 === 0) {
    parts.splice(-2, 2, `${parts[parts.length - 2]}**${parts[parts.length - 1]}`);
  }
  return parts.map((part, index) =>
    index % 2 === 1 ? <strong key={index}>{part}</strong> : part
  );
}
