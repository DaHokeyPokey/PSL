import { useContext, useEffect } from "react";
import { Link, useLocation, useParams, useSearchParams } from "react-router-dom";

import { NavbarTitleContext } from "../../app/AppShell";
import { VaultDeckBuilderPage } from "../vault/VaultDeckBuilderPage";
import { useWeeklyAdd } from "./useWeeklyAdd";

export function SeasonVaultDeckBuilderPage() {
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
      <Link className="button is-light psl-season-vault-back-link" state={{ seasonName }} to={`/seasons/${seasonId}`}>
        Back to season page
      </Link>
      {/* The Weekly Add button, then its note or status error, in rows above the workspace (#522). */}
      <div className="psl-season-vault-weekly-add">
        {weeklyAdd.renderButton("button is-light psl-season-vault-weekly-add-button")}
      </div>
      {weeklyAdd.dialogs}
      {/* Keyed by season: another season's workspace starts fresh, without this season's pool, decks or loads. */}
      <VaultDeckBuilderPage
        changedDeckIds={weeklyAdd.changedDeckIds}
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
