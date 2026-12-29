import type { ReactNode } from "react";

import type { SeasonDetail } from "../api/seasons";
import { ShortOnPhones } from "./ShortOnPhones";

// The mockups' .shead: a season's emblem, name, one line of facts, its stage's chip and the page's own controls, on the
// Season page (#704) and the playoff page (#746).
export function SeasonBand({
  children,
  className = "",
  facts,
  season,
  shortFacts,
  stage
}: {
  children: ReactNode;
  className?: string;
  facts: string;
  season: Pick<SeasonDetail, "name" | "selectedSet">;
  // What phones show instead; null keeps the facts.
  shortFacts: string | null;
  stage: { label: ReactNode; tone: string };
}) {
  return (
    <section aria-labelledby="season-band-heading" className={`box psl-season-band${className}`}>
      <SeasonEmblem name={season.name} setCode={season.selectedSet?.code} />
      <div className="psl-season-band-title">
        <h2 className="psl-season-band-name" id="season-band-heading">
          {season.name}
        </h2>
        <p className="psl-season-band-facts">
          <ShortOnPhones short={shortFacts}>{facts}</ShortOnPhones>
        </p>
      </div>
      <span className={`psl-season-stage ${stage.tone}`}>{stage.label}</span>
      <div className="psl-season-band-actions">{children}</div>
    </section>
  );
}

// The band's place while its season loads (#687, #785).
export function SeasonBandPlaceholder() {
  return (
    <div aria-hidden="true" className="box psl-season-band">
      <span className="psl-season-emblem" />
      <div className="psl-season-band-title">
        <span className="psl-skeleton" />
        <span className="psl-skeleton is-long" />
      </div>
    </div>
  );
}

// The season's symbol: its set's code, else its name's initials. Also on the season invite card (#751).
export function SeasonEmblem({ name, setCode }: { name: string; setCode: string | null | undefined }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .join("")
    .slice(0, 3);
  return (
    <div aria-label={`${name} season symbol`} className="psl-season-emblem" role="img">
      {(setCode ?? initials).toUpperCase()}
    </div>
  );
}
