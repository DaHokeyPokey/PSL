import { Link } from "react-router-dom";

import type { SeasonDetail } from "../api/seasons";

// Takes the season's name along when it is known, so the Season page's title shows it before its fetches.
export function BackLink({
  className = "psl-match-back",
  link,
  season
}: {
  className?: string;
  link: { label: string; to: string };
  season: SeasonDetail | null;
}) {
  const content = (
    <>
      <span aria-hidden="true">‹ </span>
      {link.label}
    </>
  );
  return season ? (
    <Link className={className} state={{ seasonName: season.name }} to={link.to}>
      {content}
    </Link>
  ) : (
    <Link className={className} to={link.to}>
      {content}
    </Link>
  );
}
