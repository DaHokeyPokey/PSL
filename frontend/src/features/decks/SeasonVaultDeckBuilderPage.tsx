import { useParams } from "react-router-dom";

import { VaultDeckBuilderPage } from "../vault/VaultDeckBuilderPage";

export function SeasonVaultDeckBuilderPage() {
  const { seasonId } = useParams();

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
      <section className="section psl-page-section">
        <div className="content">
          <h1>Season Vault / Deck Builder</h1>
          <p>Build season decks from your saved season card pool and export snapshots to your profile decks.</p>
        </div>
      </section>
      <VaultDeckBuilderPage seasonId={seasonId} workspaceMode="season" />
    </>
  );
}
