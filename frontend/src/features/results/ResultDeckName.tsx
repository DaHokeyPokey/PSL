// A match result keeps the deck name it was submitted with; after a rename the deck's name now
// follows it in brackets (#466). A deck that is gone has no current name, so none shows.
function renamedTo(name: string | null, currentName: string | null): string | null {
  return name !== null && currentName !== null && currentName !== name ? currentName : null;
}

// "Old name (Current name)", for titles.
export function resultDeckTitle(name: string, currentName: string | null): string {
  const current = renamedTo(name, currentName);
  return current === null ? name : `${name} (${current})`;
}

// The small "(Current name)" shown after a result's deck name; the match page says "(now Current name)" (#792).
export function ResultDeckCurrentName({
  currentName,
  name,
  prefix = ""
}: {
  currentName: string | null;
  name: string | null;
  prefix?: string;
}) {
  const current = renamedTo(name, currentName);
  return current === null ? null : (
    <>
      {" "}
      <small className="psl-result-note">{`(${prefix}${current})`}</small>
    </>
  );
}
