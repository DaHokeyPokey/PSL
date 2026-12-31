import { ChevronLeft } from "lucide-react";
import { useContext, useEffect } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";

import { NavbarTitleContext } from "../../app/AppShell";
import { VaultDeckBuilderPage } from "../vault/VaultDeckBuilderPage";
import { useWeeklyAdd } from "./useWeeklyAdd";

// Another season's address starts a new workspace (#881): its Weekly Add, card details and title start with it. A link
// within the season (?open=) keeps the workspace open.
export function SeasonVaultDeckBuilderPage() {
  const { seasonId } = useParams();
  return <SeasonWorkspace key={seasonId ?? ""} />;
}

function SeasonWorkspace() {
  const location = useLocation();
  const { seasonId } = useParams();
  // The season page links here with the module to open; without one, the player picks.
  const [searchParams] = useSearchParams();
  const open = searchParams.get("open");
  const openModule = open === "pool" ? "Vault" : open === "decks" ? "Deck" : undefined;
  const setNavbarTitle = useContext(NavbarTitleContext);
  const weeklyAdd = useWeeklyAdd(seasonId, routeSeasonNameFromState(location.state));
  const { seasonName } = weeklyAdd;

  useEffect(() => {
    if (!seasonName) {
      return;
    }

    setNavbarTitle(seasonName);
    return () => setNavbarTitle(null);
  }, [seasonName, setNavbarTitle]);

  if (!seasonId) {
    return (
      <section className="section psl-page-section">
        <div className="notification is-warning is-light">
          We could not determine which season workspace to open.
        </div>
      </section>
    );
  }

  return (
    <>
      {/* One strip above the workspace (#674): a plain ‹ Back to season page link, then the gold Weekly Add with
          when it closes beside it (#788). */}
      <div className="psl-season-vault-strip">
        <Link className="psl-season-vault-back-link" state={{ seasonName }} to={`/seasons/${seasonId}`}>
          <ChevronLeft aria-hidden="true" className="psl-vault-icon" size={15} />
          <span>Back to season page</span>
        </Link>
        <div className="psl-season-vault-weekly-add">
          {weeklyAdd.renderButton("button is-primary is-small psl-season-vault-weekly-add-button")}
          {weeklyAdd.deadline ? <span className="psl-season-vault-weekly-add-deadline">{weeklyAdd.deadline}</span> : null}
        </div>
      </div>
      {weeklyAdd.dialogs}
      {/* Keyed by season: another season's workspace starts fresh, without this season's pool, decks or loads. */}
      <VaultDeckBuilderPage
        changedDeckIds={weeklyAdd.changedDeckIds}
        isSeasonArchived={weeklyAdd.isSeasonArchived}
        key={seasonId}
        openModule={openModule}
        openRequestKey={location.key}
        poolReloadKey={weeklyAdd.poolReloadKey}
        seasonId={seasonId}
        seasonSets={weeklyAdd.seasonSets ?? undefined}
        weeklyAddIsDirty={weeklyAdd.isDirty}
        workspaceMode="season"
      />
    </>
  );
}

function routeSeasonNameFromState(state: unknown): string | null {
  if (typeof state !== "object" || state === null || !("seasonName" in state)) {
    return null;
  }

  const seasonName = (state as { seasonName?: unknown }).seasonName;
  return typeof seasonName === "string" && seasonName.trim() ? seasonName : null;
}
