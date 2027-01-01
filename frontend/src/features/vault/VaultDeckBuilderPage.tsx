import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react";

import { searchCards, type CardSearchOrder } from "../../api/cards";
import { ApiClientError } from "../../api/client";
import {
  copyProfileDeck,
  copySeasonDeck,
  createProfileDeck,
  createSeasonDeck,
  deleteProfileDeck,
  deleteSeasonDeck,
  exportSeasonDeckToProfile,
  loadProfileDeck,
  loadProfileDecks,
  loadSeasonDeck,
  loadSeasonDecks,
  renameProfileDeck,
  renameSeasonDeck,
  saveProfileDeckCards,
  saveSeasonDeckCards,
  setProfileDeckCover,
  setSeasonDeckCover,
  type ProfileDeckSummary
} from "../../api/decks";
import { loadProfileVault, type ProfileVaultDetail } from "../../api/profile";
import { loadSeason } from "../../api/seasons";
import { changeCardPoolFinish, loadCompleteCardPool, type CardFinish, type CardPoolEntry } from "../../api/vault";
import { useAuthSession, useCurrentSeason, type CurrentSeason } from "../../app/AuthSessionContext";
import {
  ANNOUNCEMENT_LOST_NOTE,
  announce,
  answerOpenerRequest,
  openViewerWindow,
  PAGE_ID,
  useAnnouncements,
  type OpenerReply
} from "../../app/viewerWindows";
import { ToastNotification, type ToastTone } from "../../components/ToastNotification";
import { CANNOT_UNDO, useConfirmAction } from "../../components/useConfirmAction";
import { leaveWarningMessage, useUnsavedChangesWarning } from "../../components/useUnsavedChangesWarning";
import { ChevronLeft, ChevronRight, Save } from "lucide-react";
import { appendCardsToDraft, buildDeckDraftSummary, saveDeckCardsFromDraft } from "../decks/deckDrafts";
import { useDeckOwnershipCheck } from "../decks/useDeckOwnershipCheck";
import { useWeeklyAdd } from "../decks/useWeeklyAdd";
import {
  cloneDeckCards,
  deckCardsMatch,
  deckDraftChanges,
  profileVaultDraftChanges,
  profileVaultDraftIsDirty,
  syncSelectedCardQuantities
} from "./vaultDeckBuilderState";
import { useVaultCardFilters, type VaultCardFilterState } from "./useVaultCardFilters";
import type { LibraryDensity, LibraryView } from "./LibraryPrimitives";
import { useDeckCardView, useDeckLibraryDensity } from "./useDeckLibraryView";
import { useHideLands } from "./useHideLands";
import { createVaultWorkspaceRenderers, otherVaultPane, vaultModuleLabel, vaultPaneHomeLabel } from "./VaultWorkspacePanels";
import type { DeckNameDraft } from "./ActiveDeckHeader";
import { CollectionSetPicker } from "./CollectionSetPicker";
import { DeckCoverDialog } from "./DeckCoverDialog";
import { ExportDialog, type ExportDialogProps } from "./ExportDialog";
import { ImportWizardDialog } from "./ImportWizardDialog";
import { VaultCardInspector, withChangedPoolRows } from "./VaultCardInspector";
import { createVaultCardInteractions } from "./VaultCardInteractions";
import {
  cardMatchesManaColor,
  cardMatchesManaValue,
  cardMatchesVaultFilters,
  collectionCardStacks,
  deckCardSelectionKey,
  deckCardStackKey,
  deckCardFromDraftCard,
  deckCardStackFromGroup,
  deckCardSummaryFromVaultCard,
  deckDraftCardFromDeckCard,
  facetDeckCards,
  filterSetsForQuery,
  groupSetFilterItems,
  isUnownedVaultCard,
  loadAllSetCards,
  loadAllVaultSets,
  mergeProfileDeckSummaries,
  mergeSeasonDeckSummaries,
  orderDeckCardStacks,
  orderVaultCards,
  ownedVaultCardFromProfileVaultEntry,
  ownedVaultCardFromSeasonCardPoolEntry,
  paginateDeckCardStacks,
  paginateVaultCards,
  profileVaultDeckFromDetail,
  profileVaultDeckFromSummary,
  safeDeckPersistenceError,
  safeVaultPersistenceError,
  seasonVaultDeckFromDetail,
  seasonVaultDeckFromSummary,
  setsForCards,
  sourceCardSelectionKey,
  unownedVaultCard,
  vaultCardFromSearchItem,
  vaultCardSelectionKey,
  vaultCardSelectionLimit,
  vaultCardTotalsLabel,
  vaultDeckTotalCardCount,
  vaultPagination,
  vaultSearchPagination,
  withMovedVaultFinish,
  type VaultPaneTab
} from "./VaultCardPresentation";
import { useVaultCardColumns } from "./VaultCardTable";

import {
  PROFILE_WORKSPACE_MODULES,
  SEASON_WORKSPACE_MODULES,
  VAULT_DECK_SIZE_OPTIONS,
  VAULT_MANA_FILTERS,
  VAULT_MANA_VALUE_OPTIONS,
  VAULT_RARITY_OPTIONS,
  type DeckPaneView,
  type OwnedVaultCard,
  type VaultCardFilters,
  type VaultCardOrder,
  type VaultCardSummary,
  type VaultDeck,
  type VaultDeckBuilderPageProps,
  type VaultDeckSize,
  type VaultFilterFacet,
  type VaultModule,
  type VaultModuleOption,
  type VaultPane,
  type VaultPaneModuleId,
  type VaultSearchResults,
  type VaultSetSearchItem
} from "./vaultDeckBuilderTypes";

// The Vault pane lists every card until a search narrows it, as the Weekly Add mini Vault does.
const NO_VAULT_FILTERS: VaultCardFilters = { manaColors: [], manaValues: [], query: "", rarities: [], setCodes: [] };

function deckWithCardsAdded(deck: VaultDeck, cardsToAdd: VaultCardSummary[]): VaultDeck {
  if (cardsToAdd.length === 0) {
    return deck;
  }
  return {
    ...deck,
    cards: appendCardsToDraft(
      deck.cards.map(deckDraftCardFromDeckCard),
      cardsToAdd.map(deckCardSummaryFromVaultCard)
    ).map(deckCardFromDraftCard)
  };
}


// Why a deck's saved cards here are older than the server's; the deck and its Save step show it.
const WEEKLY_ADD_CHANGED_DECK = "Your Weekly Add changed this deck";
const REFUSED_SAVE_CHANGED_DECK = "This deck changed since you opened it";

const SEASON_MODULE_PREFIX = "season:";
// /vault's current-season modules (#471), after the profile's own.
const SEASON_MODULE_IDS: VaultPaneModuleId[] = ["season:Vault", "season:Deck"];

function isSeasonModuleId(id: VaultPaneModuleId): boolean {
  return id.startsWith(SEASON_MODULE_PREFIX);
}

function moduleOfId(id: VaultPaneModuleId): VaultModule {
  return (isSeasonModuleId(id) ? id.slice(SEASON_MODULE_PREFIX.length) : id) as VaultModule;
}

// How a workspace reaches the page's panes, which may also hold the other workspace's modules (#471).
interface VaultWorkspacePanes {
  // This workspace's module in the pane; null when the pane is home or shows another workspace's module.
  module: (pane: VaultPane) => VaultModule | null;
  // Opens one of this workspace's modules in the pane, as its module card does.
  open: (pane: VaultPane, module: VaultModule) => void;
  // Puts one of this workspace's modules in the pane, or empties it, and nothing more.
  set: (pane: VaultPane, module: VaultModule | null) => void;
  // Shows the pane: expanded on desktop, and the active one on small screens.
  show: (pane: VaultPane) => void;
  // What the panes show, as a number every change moves on: a pane switching module, or a workspace opening, leaving
  // or deleting its deck. A window's Open Deck keeps the number it saw and answers yes only while it holds (#755).
  view: () => number;
  viewChanged: () => void;
  // Every module on the page that an empty pane's tiles offer.
  homeOptions: (pane: VaultPane) => VaultModuleOption[];
  // Every module on the page as the pane's tabs (#674): its own, the free ones, and the other pane's, dimmed.
  tabs: (pane: VaultPane) => VaultPaneTab[];
  openOption: (pane: VaultPane, id: VaultPaneModuleId) => void;
  // The deck open in the other pane, which the pane's Add button puts its selected cards in (#935), and why it refuses
  // them, as a dropped card is refused: the other workspace's deck (#471), a Collection, a locked season's deck.
  otherPaneDeck: (pane: VaultPane) => { name: string; refusal: () => string | null } | null;
  // Shows a message in the page's toast (#935).
  notify: (message: string, tone: ToastTone) => void;
}

interface VaultWorkspaceOptions
  extends Pick<
    VaultDeckBuilderPageProps,
    "changedDeckIds" | "isSeasonArchived" | "poolReloadKey" | "seasonId" | "seasonSets" | "workspaceMode"
  > {
  panes: VaultWorkspacePanes;
  // An open deck's Grid or List, one choice for the page's profile and season decks (AID-717).
  deckCardView: LibraryView;
  setDeckCardView: (view: LibraryView) => void;
  // The deck library's Large or Small, one choice for both too (AID-719).
  deckLibraryDensity: LibraryDensity;
  setDeckLibraryDensity: (density: LibraryDensity) => void;
  // More Season Pool toolbar controls: the Weekly Add on /vault.
  sourceActions?: ReactNode;
  // On /vault, a season deck exported to the profile joins the profile Decks beside it.
  onDeckExported?: (deck: ProfileDeckSummary) => void;
}

type VaultWorkspace = ReturnType<typeof useVaultWorkspace>;

/**
 * The page's panes and what /vault adds to them: the current season's Season Pool and Season Decks beside the
 * profile Vault and decks (#471). Each world is one useVaultWorkspace; the season workspace page has only its own.
 */
export function VaultDeckBuilderPage({
  changedDeckIds,
  isSeasonArchived = false,
  openModule,
  openRequestKey,
  poolReloadKey,
  seasonId,
  seasonSets,
  weeklyAddIsDirty = false,
  workspaceMode = "profile"
}: VaultDeckBuilderPageProps) {
  const isSeasonWorkspace = workspaceMode === "season";
  const [leftPaneModule, setLeftPaneModule] = useState<VaultPaneModuleId | null>(null);
  const [rightPaneModule, setRightPaneModule] = useState<VaultPaneModuleId | null>(null);
  const [mobilePane, setMobilePane] = useState<VaultPane>("left");
  const [collapsedPane, setCollapsedPane] = useState<VaultPane | null>(null);
  // Moved on by every change of what the panes show (#755): see VaultWorkspacePanes.view.
  const paneViewRef = useRef(0);
  // The page's toast, on screen whichever pane shows: a refused drop or Add, and what an Add added (#471, #935).
  const [pageNotice, setPageNotice] = useState<{ message: string; tone: ToastTone } | null>(null);
  const currentSeason = useCurrentSeason();
  // Once a season module opens, the modules keep that season until the page reloads, so a menu reload that
  // finds another season never mixes two seasons' pools and decks.
  const [openedSeason, setOpenedSeason] = useState<CurrentSeason | null>(null);
  const moduleSeason = isSeasonWorkspace ? null : (openedSeason ?? currentSeason);
  const weeklyAdd = useWeeklyAdd(openedSeason?.seasonId, openedSeason?.seasonName ?? null);
  // The season's modules are for its members only (#680): an admin outside the season still has it as the current
  // season. They show once the season says this viewer is in it, and not while it is unanswered or failed. Only the
  // season itself loads to ask; its pool and decks still wait for a module to open (#471).
  const session = useAuthSession();
  const viewerId = session.status === "authenticated" ? session.user.id : null;
  const moduleSeasonId = moduleSeason?.seasonId ?? null;
  const memberCheckKey = viewerId && moduleSeasonId ? `${viewerId}:${moduleSeasonId}` : null;
  const [confirmedMemberKey, setConfirmedMemberKey] = useState<string | null>(null);
  useEffect(() => {
    if (!memberCheckKey || !moduleSeasonId) {
      return;
    }
    let isMounted = true;
    loadSeason(moduleSeasonId).then(
      (season) => {
        if (isMounted && season.userIsParticipant) {
          setConfirmedMemberKey(memberCheckKey);
        }
      },
      () => undefined
    );
    return () => {
      isMounted = false;
      // Another viewer or season asks again, never reusing this answer.
      setConfirmedMemberKey(null);
    };
  }, [memberCheckKey, moduleSeasonId]);
  const isSeasonMember = memberCheckKey !== null && confirmedMemberKey === memberCheckKey;
  const pageModules: VaultPaneModuleId[] = isSeasonWorkspace
    ? SEASON_WORKSPACE_MODULES
    : [...PROFILE_WORKSPACE_MODULES, ...(isSeasonMember ? SEASON_MODULE_IDS : [])];
  // One Grid or List for both workspaces' open decks, and one Large or Small for both deck libraries, so switching
  // one switches the other (AID-717, AID-719).
  const [deckCardView, setDeckCardView] = useDeckCardView();
  const [deckLibraryDensity, setDeckLibraryDensity] = useDeckLibraryDensity();
  const workspace = useVaultWorkspace({
    changedDeckIds,
    deckCardView,
    deckLibraryDensity,
    // The season page's own season; a profile workspace leaves it out.
    isSeasonArchived,
    panes: panesFor(false),
    poolReloadKey,
    seasonId,
    seasonSets,
    setDeckCardView,
    setDeckLibraryDensity,
    workspaceMode
  });
  const seasonModules = useVaultWorkspace({
    changedDeckIds: weeklyAdd.changedDeckIds,
    deckCardView,
    deckLibraryDensity,
    // The opened season stays until the page reloads, so it may be archived since; its read says (#914).
    isSeasonArchived: weeklyAdd.isSeasonArchived,
    onDeckExported: workspace.addProfileDeck,
    panes: panesFor(true),
    poolReloadKey: weeklyAdd.poolReloadKey,
    seasonId: moduleSeason?.seasonId,
    seasonSets: weeklyAdd.seasonSets ?? undefined,
    setDeckCardView,
    setDeckLibraryDensity,
    sourceActions: weeklyAdd.renderButton("button is-small"),
    workspaceMode: "season"
  });
  const unsavedChanges = [
    ...workspace.unsavedChanges,
    ...seasonModules.unsavedChanges,
    ...(weeklyAddIsDirty || weeklyAdd.isDirty ? ["this Weekly Add"] : [])
  ];
  const leaveWarning = useUnsavedChangesWarning(
    unsavedChanges.length > 0,
    new Intl.ListFormat("en", { type: "conjunction" }).format(unsavedChanges)
  );

  // A link's module stays where it is already open, or opens in a free pane (left first),
  // so the other pane's open deck or pool view is not replaced.
  useEffect(() => {
    if (!openModule) {
      return;
    }
    const openPane: VaultPane | null =
      leftPaneModule === openModule ? "left" : rightPaneModule === openModule ? "right" : null;
    const pane: VaultPane = openPane ?? (leftPaneModule === null ? "left" : "right");
    if (!openPane) {
      openPaneModuleId(pane, openModule);
    }
    showPane(pane);
  // Runs for each link that asks for a module, even the same one again, not on every pane change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openModule, openRequestKey]);

  // A collapsed pane hides its module on desktop, so it expands; small screens show only the active pane, so it
  // becomes that one.
  function showPane(pane: VaultPane) {
    setCollapsedPane((current) => (current === pane ? null : current));
    setMobilePane(pane);
  }

  function paneModuleId(pane: VaultPane): VaultPaneModuleId | null {
    return pane === "left" ? leftPaneModule : rightPaneModule;
  }

  function setPaneModuleId(pane: VaultPane, id: VaultPaneModuleId | null) {
    paneViewRef.current += 1;
    if (pane === "left") {
      setLeftPaneModule(id);
      return;
    }

    setRightPaneModule(id);
  }

  function workspaceFor(id: VaultPaneModuleId | null): VaultWorkspace {
    return id !== null && isSeasonModuleId(id) ? seasonModules : workspace;
  }

  function moduleLabel(id: VaultPaneModuleId): string {
    return vaultModuleLabel(moduleOfId(id), isSeasonWorkspace || isSeasonModuleId(id));
  }

  function moduleOption(id: VaultPaneModuleId): VaultModuleOption {
    return {
      detail: isSeasonModuleId(id) ? (moduleSeason?.seasonName ?? undefined) : undefined,
      id,
      label: moduleLabel(id),
      module: moduleOfId(id)
    };
  }

  function moduleOptions(pane: VaultPane): VaultModuleOption[] {
    const blockedId = paneModuleId(otherVaultPane(pane));
    return pageModules.filter((id) => id !== paneModuleId(pane) && id !== blockedId).map(moduleOption);
  }

  function paneTabs(pane: VaultPane, ownVaultId: VaultPaneModuleId): VaultPaneTab[] {
    return pageModules.map((id) => ({
      ...moduleOption(id),
      acceptsDrops: id === ownVaultId,
      state: id === paneModuleId(pane) ? "current" : id === paneModuleId(otherVaultPane(pane)) ? "other" : "open"
    }));
  }

  // A pane is named for the module it shows (#682), on desktop and phones alike; an empty pane for its home.
  function paneName(pane: VaultPane): string {
    const id = paneModuleId(pane);
    return id ? moduleLabel(id) : vaultPaneHomeLabel(pane);
  }

  function openPaneModuleId(pane: VaultPane, id: VaultPaneModuleId) {
    // A season module opens only for a confirmed member (#680).
    if (paneModuleId(otherVaultPane(pane)) === id || (isSeasonModuleId(id) && !isSeasonMember)) {
      return;
    }

    const currentId = paneModuleId(pane);
    if (currentId) {
      workspaceFor(currentId).clearModuleSelection(moduleOfId(currentId));
    }
    if (isSeasonModuleId(id) && !openedSeason) {
      setOpenedSeason(moduleSeason);
    }
    workspaceFor(id).prepareModule(moduleOfId(id));
    setPaneModuleId(pane, id);
  }

  function panesFor(isSeasonModules: boolean): VaultWorkspacePanes {
    const idOf = (module: VaultModule) =>
      (isSeasonModules ? `${SEASON_MODULE_PREFIX}${module}` : module) as VaultPaneModuleId;
    return {
      homeOptions: moduleOptions,
      module: (pane) => {
        const id = paneModuleId(pane);
        return id !== null && isSeasonModuleId(id) === isSeasonModules ? moduleOfId(id) : null;
      },
      open: (pane, module) => openPaneModuleId(pane, idOf(module)),
      openOption: openPaneModuleId,
      set: (pane, module) => setPaneModuleId(pane, module === null ? null : idOf(module)),
      show: showPane,
      tabs: (pane) => paneTabs(pane, idOf("Vault")),
      view: () => paneViewRef.current,
      viewChanged: () => {
        paneViewRef.current += 1;
      },
      otherPaneDeck: (pane) => {
        const id = paneModuleId(otherVaultPane(pane));
        const deck = id !== null && moduleOfId(id) === "Deck" ? workspaceFor(id).openDeck : null;
        if (id === null || deck === null) {
          return null;
        }
        // The other world's deck refuses first, as the pane's drop guard does before the deck's own checks.
        return {
          name: deck.name,
          refusal: () => (isSeasonModuleId(id) === isSeasonModules ? deck.refusal() : crossWorkspaceMessage(id))
        };
      },
      notify: (message, tone) => setPageNotice({ message, tone })
    };
  }

  // Season decks take cards only from the Season Pool, and profile decks only from Card Search and the Vault (#471):
  // a card dragged from one workspace's source or deck onto any pane showing the other's module is refused there,
  // so it is neither added nor dropped out of its own Vault or deck.
  function crossWorkspaceDrag(pane: VaultPane): { message: string; source: VaultWorkspace } | null {
    const id = paneModuleId(pane);
    if (id === null) {
      return null;
    }
    const target = workspaceFor(id);
    const source = target === workspace ? seasonModules : workspace;
    if (!source.cardDragIsOut()) {
      return null;
    }
    return { message: crossWorkspaceMessage(id), source };
  }

  // Why the module refuses the other workspace's cards: a deck says which cards it takes; any other pane only that
  // the two worlds don't mix.
  function crossWorkspaceMessage(id: VaultPaneModuleId): string {
    return moduleOfId(id) !== "Deck"
      ? "Cards can't move between your season and your Vault."
      : workspaceFor(id).isSeasonWorkspace
        ? "Season decks can only use cards from your Season Pool."
        : "Profile decks can only use cards from Card Search and your Vault.";
  }

  function refuseCrossWorkspaceDrop(
    event: { preventDefault: () => void; stopPropagation: () => void },
    { message, source }: { message: string; source: VaultWorkspace }
  ) {
    event.preventDefault();
    event.stopPropagation();
    source.refuseCardDrop();
    setPageNotice({ message, tone: "warning" });
  }

  function paneDropGuards(pane: VaultPane) {
    return {
      // Lets the browser send the drop, so the refusal can say why.
      onDragOverCapture: (event: { preventDefault: () => void }) => {
        if (crossWorkspaceDrag(pane)) {
          event.preventDefault();
        }
      },
      onDropCapture: (event: { preventDefault: () => void; stopPropagation: () => void }) => {
        const drag = crossWorkspaceDrag(pane);
        if (drag) {
          refuseCrossWorkspaceDrop(event, drag);
        }
      },
      onMouseUpCapture: (event: {
        clientX: number;
        clientY: number;
        preventDefault: () => void;
        stopPropagation: () => void;
      }) => {
        const drag = crossWorkspaceDrag(pane);
        if (drag && drag.source.pointerDragMovedTo(event.clientX, event.clientY)) {
          refuseCrossWorkspaceDrop(event, drag);
        }
      }
    };
  }

  // The deck can open in either pane: step 1 is the source pane, step 2 the deck pane.
  const isDeckPane = (pane: VaultPane) => {
    const id = paneModuleId(pane);
    return id !== null && moduleOfId(id) === "Deck";
  };
  const mobileDeckPane: VaultPane = isDeckPane("left") ? "left" : "right";
  const mobileStepPanes: VaultPane[] = mobileDeckPane === "left" ? ["right", "left"] : ["left", "right"];

  // Desktop only (CSS): one button per pane collapses it and then becomes its edge bar, so focus stays put.
  function renderPaneToggle(pane: VaultPane) {
    const isCollapsed = collapsedPane === pane;
    if (collapsedPane !== null && !isCollapsed) {
      return null;
    }
    const Chevron = (pane === "left") !== isCollapsed ? ChevronLeft : ChevronRight;
    const label = paneName(pane);
    return (
      <button
        aria-controls={pane === "left" ? "vault-workspace-pane" : "deck-builder-workspace-pane"}
        aria-expanded={!isCollapsed}
        aria-label={isCollapsed ? `Expand ${pane} pane: ${label}` : `Collapse ${pane} pane`}
        className="psl-vault-pane-toggle"
        onClick={() => setCollapsedPane(isCollapsed ? null : pane)}
        type="button"
      >
        <Chevron aria-hidden="true" size={16} />
        {isCollapsed ? <span className="psl-vault-pane-toggle-label">{label}</span> : null}
      </button>
    );
  }

  const leftWorkspace = workspaceFor(leftPaneModule);
  const rightWorkspace = workspaceFor(rightPaneModule);

  return (
    <section
      className="section psl-page-section psl-vault-page"
      onMouseUp={(event) => {
        workspace.finishUnhandledPointerDrag(event);
        seasonModules.finishUnhandledPointerDrag(event);
      }}
    >
      <div aria-label="Workspace panes" className="psl-vault-mobile-pane-switcher" role="group">
        {mobileStepPanes.map((pane, index) => {
          const label = paneName(pane);
          return (
            <button
              aria-controls={pane === "left" ? "vault-workspace-pane" : "deck-builder-workspace-pane"}
              aria-label={`${label} workspace`}
              aria-pressed={mobilePane === pane}
              className="button"
              key={pane}
              onClick={() => setMobilePane(pane)}
              type="button"
            >
              <span aria-hidden="true" className="psl-vault-mobile-pane-step">{index + 1}</span>
              {label}
            </button>
          );
        })}
      </div>
      <div
        className={`psl-vault-deck-workspace${
          collapsedPane ? ` psl-vault-deck-workspace-${collapsedPane}-collapsed` : ""
        }`}
      >
        <section
          aria-label={paneName("left")}
          className={`psl-vault-source-pane${mobilePane === "left" ? " psl-vault-mobile-pane-active" : ""}${
            collapsedPane === "left" ? " psl-vault-pane-collapsed" : ""
          }`}
          id="vault-workspace-pane"
          {...paneDropGuards("left")}
        >
          <div className="psl-vault-source-workspace">
            <div
              className={`psl-vault-source-content${
                leftWorkspace.paneShowsHomeSurface("left") ? " psl-vault-source-content-home" : ""
              }`}
            >
              {leftWorkspace.renderPaneBody("left")}
            </div>
          </div>
          {renderPaneToggle("left")}
        </section>

        <section
          aria-label={paneName("right")}
          className={`psl-deck-builder-pane${mobilePane === "right" ? " psl-vault-mobile-pane-active" : ""}${
            collapsedPane === "right" ? " psl-vault-pane-collapsed" : ""
          }`}
          id="deck-builder-workspace-pane"
          {...paneDropGuards("right")}
        >
          {renderPaneToggle("right")}
          <div className="psl-deck-builder-workspace">
            <div
              className={`psl-deck-builder-content${
                rightWorkspace.paneShowsHomeSurface("right") ? " psl-deck-builder-content-home" : ""
              }`}
            >
              {rightWorkspace.renderPaneBody("right")}
            </div>
          </div>
        </section>
      </div>
      {workspace.dialogs}
      {seasonModules.dialogs}
      {isSeasonWorkspace ? null : weeklyAdd.dialogs}
      {pageNotice ? (
        <ToastNotification onDismiss={() => setPageNotice(null)} tone={pageNotice.tone}>
          {pageNotice.message}
        </ToastNotification>
      ) : null}
      {/* Last, so Back or a link opens it over any dialog still open with unsaved changes (#361). */}
      {leaveWarning}
    </section>
  );
}

// One world of the Vault and deck builder: the profile Vault and decks, or a season's Season Pool and season decks.
function useVaultWorkspace({
  changedDeckIds = [],
  deckCardView,
  deckLibraryDensity,
  isSeasonArchived = false,
  onDeckExported,
  panes,
  poolReloadKey = 0,
  seasonId,
  seasonSets,
  setDeckCardView,
  setDeckLibraryDensity,
  sourceActions,
  workspaceMode = "profile"
}: VaultWorkspaceOptions) {
  const session = useAuthSession();
  const currentUserId = session.status === "authenticated" ? session.user.id : null;
  const isSeasonWorkspace = workspaceMode === "season";
  // Season decks change only once a read says the season isn't archived (#914).
  const isSeasonLocked = isSeasonArchived !== false;
  const [libraryDensity, setLibraryDensity] = useState<LibraryDensity>("large");
  // Vault/Season Pool grid or table (#89); in-memory, so every load starts in grid.
  const [vaultCardView, setVaultCardView] = useState<LibraryView>("grid");
  // Page-level (like density) so table mode survives opening and closing decks; in-memory per #86/#87.
  const [deckLibraryView, setDeckLibraryView] = useState<LibraryView>("grid");
  const searchFilters = useVaultCardFilters();
  const vaultFilters = useVaultCardFilters();
  const deckFilters = useVaultCardFilters();
  const {
    expandedSetGroups: searchExpandedSetGroups,
    manaColors: searchSelectedManaColors,
    manaValues: searchSelectedManaValues,
    openFilter: searchOpenFilter,
    order: searchOrder,
    page: searchPage,
    pageSize: searchPageSize,
    query: searchQuery,
    rarities: searchSelectedRarities,
    selectedSetCodes: searchSelectedSetCodes,
    setOrder: setSearchOrder,
    setPage: setSearchPage,
    setPageSize: setSearchPageSize,
    setFilterQuery: searchSetFilterQuery
  } = searchFilters;
  const {
    expandedSetGroups: vaultExpandedSetGroups,
    manaColors: vaultSelectedManaColors,
    manaValues: vaultSelectedManaValues,
    openFilter: vaultOpenFilter,
    order: vaultOrder,
    page: vaultPage,
    pageSize: vaultPageSize,
    query: vaultSearchQuery,
    rarities: vaultSelectedRarities,
    selectedSetCodes: vaultSelectedSetCodes,
    setOrder: setVaultOrder,
    setPage: setVaultPage,
    setPageSize: setVaultPageSize,
    setFilterQuery: vaultSetFilterQuery
  } = vaultFilters;
  const {
    expandedSetGroups: deckExpandedSetGroups,
    manaColors: deckSelectedManaColors,
    manaValues: deckSelectedManaValues,
    openFilter: openDeckFilter,
    order: deckOrder,
    page: deckPage,
    pageSize: deckPageSize,
    query: deckSearchQuery,
    rarities: deckSelectedRarities,
    selectedSetCodes: deckSelectedSetCodes,
    setExpandedSetGroups: setDeckExpandedSetGroups,
    setManaColors: setDeckSelectedManaColors,
    setManaValues: setDeckSelectedManaValues,
    setOpenFilter: setOpenDeckFilter,
    setOrder: setDeckOrder,
    setPage: setDeckPage,
    setPageSize: setDeckPageSize,
    setQuery: setDeckSearchQuery,
    setRarities: setDeckSelectedRarities,
    setSelectedSetCodes: setDeckSelectedSetCodes,
    setSetFilterQuery: setDeckSetFilterQuery,
    setFilterQuery: deckSetFilterQuery
  } = deckFilters;
  const [submittedSearchFilters, setSubmittedSearchFilters] = useState<VaultCardFilters | null>(null);
  const [submittedVaultFilters, setSubmittedVaultFilters] = useState<VaultCardFilters>(NO_VAULT_FILTERS);
  const [availableSets, setAvailableSets] = useState<VaultSetSearchItem[]>([]);
  const [searchResults, setSearchResults] = useState<VaultSearchResults | null>(null);
  const [isSearchingSourceCards, setIsSearchingSourceCards] = useState(false);
  const [sourceSearchError, setSourceSearchError] = useState<string | null>(null);
  // Bumped by each Card Search, so only the latest one may change the results.
  const searchRequestRef = useRef(0);
  const [setListError, setSetListError] = useState<string | null>(null);
  const [savedOwnedCards, setSavedOwnedCards] = useState<OwnedVaultCard[]>([]);
  const [ownedCards, setOwnedCards] = useState<OwnedVaultCard[]>([]);
  // Off on every load; unowned printings stay a separate list and never join ownedCards (AID-167).
  const [showUnownedCards, setShowUnownedCards] = useState(false);
  const [storedHideLands, setStoredHideLands] = useHideLands();
  // Only the Season Pool hides lands (#469); the profile Vault always shows them.
  const hideLands = isSeasonWorkspace && storedHideLands;
  const [unownedSetCards, setUnownedSetCards] = useState<{ cards: VaultCardSummary[]; setKey: string } | null>(null);
  const [unownedCardsError, setUnownedCardsError] = useState<string | null>(null);
  const [isLoadingProfileVault, setIsLoadingProfileVault] = useState(false);
  const [isWorkspaceVaultLoaded, setIsWorkspaceVaultLoaded] = useState(false);
  // Bumped by each Season Pool load, so only the latest one may change the pool.
  const seasonPoolRequestRef = useRef(0);
  // True while the latest Season Pool load is still out.
  const isSeasonPoolLoadOutRef = useRef(false);
  // Bumped per deck by each deck detail load, so only that deck's latest load may change it.
  const deckDetailRequestRef = useRef<Record<string, number>>({});
  // Decks whose own save is out; nothing clears one before that save answers.
  const savingDeckIdsRef = useRef(new Set<string>());
  // Bumped by each deck name reload after a rename, so only the latest one applies (AID-414).
  const deckNameReloadRef = useRef(0);
  // The request number of each deck's detail load still out; a Weekly Add reset moves the counter past it.
  const deckDetailLoadOutRef = useRef<Record<string, number>>({});
  // False once the workspace unmounts, so a load answering later tells no window its deck shows here (#755).
  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);
  // Cards dropped on a deck before its detail loaded; its latest load adds them when it lands (#440).
  const droppedDeckCardsRef = useRef<Record<string, VaultCardSummary[]>>({});
  // One finish change at a time, across pop-ups, so their answers cannot land out of order (#334).
  const [isChangingPoolFinish, setIsChangingPoolFinish] = useState(false);
  const [isSavingProfileVault, setIsSavingProfileVault] = useState(false);
  const [profileVaultError, setProfileVaultError] = useState<string | null>(null);
  const [vaultNotice, setVaultNotice] = useState<string | null>(null);
  // The saved Vault's version; each save sends it so the server can refuse a stale one.
  const [savedVaultVersion, setSavedVaultVersion] = useState<string | null>(null);
  const [decks, setDecks] = useState<VaultDeck[]>([]);
  // Why a deck's saved cards are old, by deck: a Weekly Add save changed it while it held unsaved edits (#534), or the
  // server refused its save (#810). The edits stay until the deck reloads.
  const [deckChanges, setDeckChanges] = useState<Record<string, string | undefined>>({});
  const [areDecksLoaded, setAreDecksLoaded] = useState(false);
  const [isLoadingDecks, setIsLoadingDecks] = useState(false);
  // Decks whose latest detail load is out, so a deck shows only its own spinner (#797).
  const [loadingDeckIds, setLoadingDeckIds] = useState<string[]>([]);
  const [isSavingDeck, setIsSavingDeck] = useState(false);
  const [isCopyingDeck, setIsCopyingDeck] = useState(false);
  const [isDeletingDeck, setIsDeletingDeck] = useState(false);
  const [isExportingDeck, setIsExportingDeck] = useState(false);
  // Newest last. A failed deck load names its deck, so it shows on that deck and in the deck list, never over another
  // deck, and only that deck's own load or its deletion takes it away (#797).
  const [deckErrors, setDeckErrors] = useState<{ deckId?: string; message: string }[]>([]);
  const setDeckError = (message: string | null, deckId?: string) =>
    setDeckErrors((errors) =>
      message === null
        ? errors.filter((error) => error.deckId)
        : [...errors.filter((error) => error.deckId !== deckId), { deckId, message }]
    );
  const [deckSuccess, setDeckSuccess] = useState<string | null>(null);
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [deckPaneView, setDeckPaneView] = useState<DeckPaneView>("home");
  const [isCreateDeckDialogOpen, setIsCreateDeckDialogOpen] = useState(false);
  const [isImportWizardOpen, setIsImportWizardOpen] = useState(false);
  // The export dialog (#274) and what it exports.
  const [exportDialog, setExportDialog] = useState<Omit<ExportDialogProps, "onClose"> | null>(null);
  // The Vault table's Columns choice, whose chooser sits beside the view toggle (#674).
  const vaultColumnChoice = useVaultCardColumns();
  // Set when the in-page Import stands in for a window the browser blocked (#475).
  const [isImportWindowBlocked, setIsImportWindowBlocked] = useState(false);
  // Bumped when another PSL page or window changed the saved Vault (#475), so it loads again.
  const [vaultReloadKey, setVaultReloadKey] = useState(0);
  const [deckNameDraft, setDeckNameDraft] = useState("");
  // A deck's size, or a Collection (#283) with the sets it holds.
  const [deckSizeDraft, setDeckSizeDraft] = useState<VaultDeckSize | "collection">(40);
  const [collectionSetCodesDraft, setCollectionSetCodesDraft] = useState<string[]>([]);
  // A deck name being typed (#466): in the Rename Deck dialog from the library, or in place in the open deck's header.
  const [renameDraft, setRenameDraft] = useState<(DeckNameDraft & { deckId: string; inHeader: boolean }) | null>(null);
  // The deck whose cover gallery is open (#467).
  const [coverDeckId, setCoverDeckId] = useState<string | null>(null);
  // Its cards' failed load, per deck so a late failure never shows in another deck's gallery.
  const [coverLoadError, setCoverLoadError] = useState<{ deckId: string; message: string } | null>(null);
  const [selectedCard, setSelectedCard] = useState<VaultCardSummary | null>(null);
  const [searchSelectedCardIds, setSearchSelectedCardIds] = useState<string[]>([]);
  const [searchSelectedCardQuantities, setSearchSelectedCardQuantities] = useState<Record<string, number>>({});
  const [vaultSelectedCardIds, setVaultSelectedCardIds] = useState<string[]>([]);
  const [vaultSelectedCardQuantities, setVaultSelectedCardQuantities] = useState<Record<string, number>>({});
  const [deckSelectedCardIds, setDeckSelectedCardIds] = useState<string[]>([]);
  const [deckSelectedCardQuantities, setDeckSelectedCardQuantities] = useState<Record<string, number>>({});
  const [sourceDragSelectionIds, setSourceDragSelectionIds] = useState<string[]>([]);
  const [deckDragSelectionIds, setDeckDragSelectionIds] = useState<string[]>([]);
  const [sourceDragModule, setSourceDragModule] = useState<Extract<VaultModule, "Search" | "Vault"> | null>(null);
  const [activeDeckDropTargetId, setActiveDeckDropTargetId] = useState<string | null>(null);
  const [activeVaultDropTargetPane, setActiveVaultDropTargetPane] = useState<VaultPane | null>(null);
  const sourceDragSelectionIdsRef = useRef<string[]>([]);
  const sourceDragModuleRef = useRef<Extract<VaultModule, "Search" | "Vault"> | null>(null);
  const sourceDropHandledRef = useRef(false);
  const sourceDragFinishedRef = useRef(false);
  const sourcePointerDragStartRef = useRef<{
    ids: string[];
    module: Extract<VaultModule, "Search" | "Vault">;
    x: number;
    y: number;
  } | null>(null);
  const deckDragSelectionIdsRef = useRef<string[]>([]);
  const deckDragFinishedRef = useRef(false);
  const deckPointerDragStartRef = useRef<{
    ids: string[];
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    if (sourceDragSelectionIds.length === 0 && deckDragSelectionIds.length === 0) {
      return;
    }

    const finishPointerDrag = (event: globalThis.MouseEvent) => {
      finishUnhandledPointerDragAt(event.clientX, event.clientY);
    };
    document.addEventListener("mouseup", finishPointerDrag);
    return () => document.removeEventListener("mouseup", finishPointerDrag);
  // Drag cleanup reads refs; listener updates only when active selections change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deckDragSelectionIds, sourceDragSelectionIds]);

  const activeDeck = activeDeckId ? decks.find((deck) => deck.deckId === activeDeckId) ?? null : null;
  const isLoadingActiveDeck = activeDeckId !== null && loadingDeckIds.includes(activeDeckId);
  const deckError =
    deckErrors.filter((error) => !error.deckId || deckPaneView === "home" || error.deckId === activeDeckId).at(-1)
      ?.message ?? null;
  const activeDeckCards = activeDeck?.cards;
  const activeDeckIdOrFallback = activeDeck?.deckId ?? "";
  // The Vault's and the deck's lists, filters and sorts below run again only when what they read changes, not on every
  // render, such as a letter typed in another field (#551).
  const activeDeckDraftCards = useMemo(() => (activeDeckCards ?? []).map(deckDraftCardFromDeckCard), [activeDeckCards]);
  // The server works out ownership and copy limits (#495); a season deck needs its season to ask.
  const ownershipCheck = useDeckOwnershipCheck({
    cards:
      activeDeck?.isLoaded && !activeDeck.isCollection && (!isSeasonWorkspace || seasonId) ? activeDeckDraftCards : null,
    // A Collection holds no cards of its own, so nothing is checked for it (#283).
    deckId: activeDeck && !activeDeck.isCollection ? activeDeck.deckId : null,
    ownershipSource: savedOwnedCards,
    reloadKey: poolReloadKey,
    seasonId: isSeasonWorkspace ? (seasonId ?? null) : null
  });
  const hasActiveDeck = Boolean(activeDeck);
  const activeDeckSummary = useMemo(
    () =>
      hasActiveDeck
        ? buildDeckDraftSummary(activeDeckDraftCards, ownershipCheck.answer, ownershipCheck.status)
        : null,
    [activeDeckDraftCards, hasActiveDeck, ownershipCheck.answer, ownershipCheck.status]
  );
  const activeCollection = activeDeck?.collection;
  // A Collection's cards are the saved Vault's cards from its sets (#283), so they follow every Vault save.
  const activeDeckStacks = useMemo(
    () =>
      activeCollection
        ? collectionCardStacks(savedOwnedCards, activeCollection)
        : activeDeckSummary
          ? activeDeckSummary.groups.map(deckCardStackFromGroup)
          : [],
    [activeCollection, activeDeckSummary, savedOwnedCards]
  );
  const searchSetFilterItems = useMemo(
    () => groupSetFilterItems(filterSetsForQuery(availableSets, searchSetFilterQuery)),
    [availableSets, searchSetFilterQuery]
  );
  // With unowned cards showing, the set filter offers every set (Vault) or every season set (Season Pool, AID-170),
  // so a player can pick one they own nothing from.
  const vaultSetFilterSets = useMemo(
    () =>
      !showUnownedCards
        ? setsForCards(ownedCards)
        : isSeasonWorkspace
          ? (seasonSets ?? setsForCards(ownedCards))
          : availableSets,
    [availableSets, isSeasonWorkspace, ownedCards, seasonSets, showUnownedCards]
  );
  const vaultSetFilterItems = useMemo(
    () => groupSetFilterItems(filterSetsForQuery(vaultSetFilterSets, vaultSetFilterQuery)),
    [vaultSetFilterQuery, vaultSetFilterSets]
  );
  const currentSearchFilters = searchFilters.snapshot;
  const currentVaultFilters = vaultFilters.snapshot;
  const currentDeckFilters = deckFilters.snapshot;
  const filteredOwnedCards = useMemo(
    () => ownedCards.filter((ownedCard) => cardMatchesVaultFilters(ownedCard, submittedVaultFilters)),
    [ownedCards, submittedVaultFilters]
  );
  // The season's sets, or the sets the submitted Vault filter chose; sorted so the same sets load once.
  const unownedSetCodes = [
    ...new Set(
      (isSeasonWorkspace ? (seasonSets ?? []).map((set) => set.code) : submittedVaultFilters.setCodes).map((code) =>
        code.toUpperCase()
      )
    )
  ].sort();
  const unownedSetKey = showUnownedCards ? unownedSetCodes.join(",") : "";
  const loadedUnownedSetCards =
    unownedSetKey && unownedSetCards?.setKey === unownedSetKey ? unownedSetCards.cards : null;
  const filteredUnownedCards = useMemo(() => {
    const ownedCardIds = new Set(ownedCards.map((ownedCard) => ownedCard.cardId));
    return (loadedUnownedSetCards ?? [])
      .filter((card) => !ownedCardIds.has(card.cardId))
      .map(unownedVaultCard)
      .filter((card) => cardMatchesVaultFilters(card, submittedVaultFilters));
  }, [loadedUnownedSetCards, ownedCards, submittedVaultFilters]);
  const vaultTotalsText = useMemo(() => {
    // Pool counts leave out the included basic land copies (#333).
    const countedOwnedCards = filteredOwnedCards.filter((ownedCard) => !ownedCard.isIncluded);
    if (!loadedUnownedSetCards) {
      return vaultCardTotalsLabel(countedOwnedCards, null);
    }
    const shownSetCodes = new Set(unownedSetKey.split(","));
    const owned = new Set(
      countedOwnedCards.filter((ownedCard) => shownSetCodes.has(ownedCard.setCode)).map((ownedCard) => ownedCard.cardId)
    ).size;
    return vaultCardTotalsLabel(countedOwnedCards, { owned, total: owned + filteredUnownedCards.length });
  }, [filteredOwnedCards, filteredUnownedCards, loadedUnownedSetCards, unownedSetKey]);
  const unownedCardsStatus = !showUnownedCards
    ? null
    : unownedSetKey === ""
      ? isSeasonWorkspace
        ? null
        : "Choose a set and search to show its unowned cards."
      : (unownedCardsError ?? (loadedUnownedSetCards ? null : "Loading unowned cards."));
  const filteredDeckCardStacks = useMemo(
    () => activeDeckStacks.filter((deckCardStack) => cardMatchesVaultFilters(deckCardStack.card, currentDeckFilters)),
    [activeDeckStacks, currentDeckFilters]
  );
  const filteredDeckCardTotal = useMemo(
    () => filteredDeckCardStacks.reduce((totalQuantity, deckCardStack) => totalQuantity + deckCardStack.quantity, 0),
    [filteredDeckCardStacks]
  );
  const deckCardsForFilters = useMemo(
    () => activeDeckStacks.map((deckCardStack) => deckCardStack.card),
    [activeDeckStacks]
  );
  const deckSetCatalog = useMemo(() => setsForCards(deckCardsForFilters), [deckCardsForFilters]);
  const { deckManaFilterOptions, deckManaValueOptions, deckRarityOptions, deckSetFilterSets } = useMemo(() => {
    const deckManaFilterCards = facetDeckCards(deckCardsForFilters, "mana", currentDeckFilters);
    const deckRarityFilterCards = facetDeckCards(deckCardsForFilters, "rarity", currentDeckFilters);
    const deckManaValueFilterCards = facetDeckCards(deckCardsForFilters, "totalMana", currentDeckFilters);
    return {
      deckManaFilterOptions: VAULT_MANA_FILTERS.filter((manaColor) =>
        deckManaFilterCards.some((card) => cardMatchesManaColor(card, manaColor.symbol))
      ),
      deckManaValueOptions: VAULT_MANA_VALUE_OPTIONS.filter((manaValue) =>
        deckManaValueFilterCards.some((card) => cardMatchesManaValue(card, manaValue))
      ),
      deckRarityOptions: VAULT_RARITY_OPTIONS.filter((rarityOption) =>
        deckRarityFilterCards.some((card) => card.rarity.toLowerCase() === rarityOption.value)
      ),
      deckSetFilterSets: setsForCards(facetDeckCards(deckCardsForFilters, "set", currentDeckFilters))
    };
  }, [currentDeckFilters, deckCardsForFilters]);
  const deckSetFilterItems = useMemo(
    () => groupSetFilterItems(filterSetsForQuery(deckSetFilterSets, deckSetFilterQuery)),
    [deckSetFilterQuery, deckSetFilterSets]
  );
  const paginatedSearchCards = searchResults?.items ?? [];
  const searchPagination = vaultSearchPagination(searchResults, searchPageSize, searchPage);
  // After the totals, so hidden lands still count in them.
  const sortedVaultCards = useMemo(
    () =>
      orderVaultCards(
        [...filteredOwnedCards, ...filteredUnownedCards].filter((card) => !(hideLands && card.isIncluded)),
        vaultOrder
      ),
    [filteredOwnedCards, filteredUnownedCards, hideLands, vaultOrder]
  );
  const vaultPaginationState = vaultPagination(sortedVaultCards.length, vaultPageSize, vaultPage);
  const paginatedVaultCards = paginateVaultCards(sortedVaultCards, vaultPaginationState);
  // Selection, select-all, and drags only ever see owned cards.
  const paginatedOwnedCards = paginatedVaultCards.filter((card) => !isUnownedVaultCard(card));
  const sortedDeckCardStacks = useMemo(
    () => orderDeckCardStacks(filteredDeckCardStacks, deckOrder),
    [deckOrder, filteredDeckCardStacks]
  );
  const deckPagination = vaultPagination(sortedDeckCardStacks.length, deckPageSize, deckPage);
  const paginatedDeckCardStacks = paginateDeckCardStacks(sortedDeckCardStacks, deckPagination);
  const activeDeckTotalCardCount = activeDeck ? vaultDeckTotalCardCount(activeDeck) : 0;
  const visibleSearchSelectionIds = paginatedSearchCards.map(sourceCardSelectionKey);
  const visibleVaultSelectionIds = paginatedOwnedCards.map(vaultCardSelectionKey);
  const visibleDeckSelectionIds = activeDeck
    ? paginatedDeckCardStacks.map((deckCardStack) => deckCardSelectionKey(activeDeck.deckId, deckCardStack.stackKey))
    : [];
  const searchSelectionMode = searchSelectedCardIds.length > 0;
  const vaultSelectionMode = vaultSelectedCardIds.length > 0;
  const deckSelectionMode = deckSelectedCardIds.length > 0;
  const sourceDropModule =
    sourceDragModule ??
    sourcePointerDragStartRef.current?.module ??
    (searchSelectionMode && !vaultSelectionMode
      ? "Search"
      : vaultSelectionMode && !searchSelectionMode
        ? "Vault"
        : null);
  const sourceDropTargetIsAvailable = sourceDropModule !== null;
  // Like a deck (#440), the Vault takes cards and saves only once loaded: a save from a Vault that never loaded
  // would set every copy it doesn't list to 0 (#627).
  const vaultDropTargetIsAvailable = !isSeasonWorkspace && isWorkspaceVaultLoaded && sourceDropModule === "Search";
  const allVisibleSearchCardsSelected =
    visibleSearchSelectionIds.length > 0 &&
    visibleSearchSelectionIds.every((selectionId) => searchSelectedCardIds.includes(selectionId));
  const allVisibleVaultCardsSelected =
    visibleVaultSelectionIds.length > 0 &&
    visibleVaultSelectionIds.every((selectionId) => vaultSelectedCardIds.includes(selectionId));
  const allVisibleDeckCardsSelected =
    visibleDeckSelectionIds.length > 0 &&
    visibleDeckSelectionIds.every((selectionId) => deckSelectedCardIds.includes(selectionId));
  const searchFiltersAreActive = searchFilters.filtersAreActive(submittedSearchFilters);
  const vaultFiltersAreActive =
    vaultFilters.filtersAreActive() || Object.values(submittedVaultFilters).some((value) => value.length > 0);
  const deckFiltersAreActive = deckFilters.filtersAreActive();
  const vaultIsDirty = useMemo(
    () => !isSeasonWorkspace && isWorkspaceVaultLoaded && profileVaultDraftIsDirty(savedOwnedCards, ownedCards),
    [isSeasonWorkspace, isWorkspaceVaultLoaded, ownedCards, savedOwnedCards]
  );
  // Read when a Vault reload answers, which may be after the player changed the Vault.
  const vaultIsDirtyRef = useRef(false);
  useEffect(() => {
    vaultIsDirtyRef.current = vaultIsDirty;
  });
  // Bumped by every Vault save or import this page takes in, so a load sent before it knows it is stale.
  const vaultWriteRef = useRef(0);
  const unsavedDecks = useMemo(() => decks.filter((deck) => !deckCardsMatch(deck.cards, deck.savedCards)), [decks]);
  const deckIsDirty = activeDeck !== null && unsavedDecks.includes(activeDeck);
  const activeDeckChange = activeDeck ? deckChanges[activeDeck.deckId] : undefined;
  // Read when a confirm step runs, which may be after a Weekly Add marked the deck (#534).
  const deckChangesRef = useRef(deckChanges);
  // Read when a deck's save answers, which may be after its cards changed.
  const decksRef = useRef(decks);
  // Read when a confirm step or a deck load ends, which may be after the season turned out archived (#914).
  const isSeasonArchivedRef = useRef(isSeasonArchived);
  useEffect(() => {
    deckChangesRef.current = deckChanges;
    decksRef.current = decks;
    isSeasonArchivedRef.current = isSeasonArchived;
  });

  // Why a deck can't change now, null when it can (#914): as the season stands when the change lands, so a step
  // confirmed or a deck load answered after the season's read changed follows that read.
  function seasonDeckLockReason(): string | null {
    const archived = isSeasonArchivedRef.current;
    if (archived === false) {
      return null;
    }
    return archived ? "Decks can't change once the season is archived." : "Decks can change once the season loads.";
  }

  // Keeps a confirm step open with the reason, rather than changing a deck the season locked meanwhile (#914).
  function refuseLockedDeckChange() {
    const lockReason = seasonDeckLockReason();
    if (lockReason) {
      throw new Error(lockReason);
    }
  }
  const { confirmAction, confirmElements } = useConfirmAction();

  // A read found the season archived with changes open (#914): the server refuses them now, so the decks go back to
  // what is saved, cards dropped on a deck still loading are let go, and the new deck and a name being typed close,
  // rather than staying unsavable behind a leave warning. While the season is unknown they all stay as they are.
  const isSeasonFoundArchived = isSeasonArchived === true;
  useEffect(() => {
    if (!isSeasonFoundArchived) {
      return;
    }
    droppedDeckCardsRef.current = {};
    setDecks((currentDecks) =>
      currentDecks.some((deck) => !deckCardsMatch(deck.cards, deck.savedCards))
        ? currentDecks.map((deck) =>
            deckCardsMatch(deck.cards, deck.savedCards) ? deck : { ...deck, cards: cloneDeckCards(deck.savedCards) }
          )
        : currentDecks
    );
    setDeckSelectedCardIds((cardIds) => (cardIds.length > 0 ? [] : cardIds));
    setIsCreateDeckDialogOpen(false);
    setRenameDraft(null);
  }, [isSeasonFoundArchived]);

  useEffect(() => {
    setSearchPage(1);
  }, [searchOrder, searchPageSize, setSearchPage]);

  useEffect(() => {
    setVaultPage(1);
  }, [showUnownedCards, vaultOrder, vaultPageSize, setVaultPage]);

  useEffect(() => {
    if (!unownedSetKey) {
      return;
    }

    let isCurrent = true;
    setUnownedCardsError(null);
    loadAllSetCards(unownedSetKey.split(","))
      .then((cards) => {
        if (isCurrent) {
          setUnownedSetCards({ cards, setKey: unownedSetKey });
        }
      })
      .catch(() => {
        if (isCurrent) {
          setUnownedCardsError("We could not load unowned cards.");
        }
      });
    return () => {
      isCurrent = false;
    };
  }, [unownedSetKey]);

  useEffect(() => {
    setSearchSelectedCardQuantities((currentQuantities) =>
      syncSelectedCardQuantities(currentQuantities, searchSelectedCardIds)
    );
  }, [searchSelectedCardIds]);

  useEffect(() => {
    setVaultSelectedCardQuantities((currentQuantities) =>
      syncSelectedCardQuantities(
        currentQuantities,
        vaultSelectedCardIds,
        new Map(ownedCards.map((ownedCard) => [vaultCardSelectionKey(ownedCard), vaultCardSelectionLimit(ownedCard)]))
      )
    );
  }, [ownedCards, vaultSelectedCardIds]);

  // A deck tile's stepper picks up to the copies of its stack in the deck (AID-669).
  useEffect(() => {
    const stackCopies = new Map<string, number>();
    for (const deckCard of activeDeck?.cards ?? []) {
      const selectionId = deckCardSelectionKey(activeDeck?.deckId ?? "", deckCardStackKey(deckCard.card));
      stackCopies.set(selectionId, (stackCopies.get(selectionId) ?? 0) + 1);
    }
    setDeckSelectedCardQuantities((currentQuantities) =>
      syncSelectedCardQuantities(currentQuantities, deckSelectedCardIds, stackCopies)
    );
  }, [activeDeck, deckSelectedCardIds]);

  useEffect(() => {
    setDeckPage(1);
  }, [
    activeDeckId,
    deckOrder,
    deckPageSize,
    deckSearchQuery,
    deckSelectedManaColors,
    deckSelectedManaValues,
    deckSelectedRarities,
    deckSelectedSetCodes,
    setDeckPage
  ]);

  useEffect(() => {
    if (isSeasonWorkspace) {
      return;
    }

    let isCurrent = true;

    async function loadSets() {
      try {
        const sets = await loadAllVaultSets();
        if (isCurrent) {
          setAvailableSets(sets);
          setSetListError(null);
        }
      } catch {
        if (isCurrent) {
          setSetListError("Set list unavailable.");
        }
      }
    }

    void loadSets();
    return () => {
      isCurrent = false;
    };
  }, [isSeasonWorkspace]);

  useEffect(() => {
    if (isSeasonWorkspace) {
      setSavedOwnedCards([]);
      setOwnedCards([]);
      setSavedVaultVersion(null);
      setIsWorkspaceVaultLoaded(false);
      setProfileVaultError(null);
      return;
    }

    let isCurrent = true;
    const writesAtStart = vaultWriteRef.current;
    // A save or import taken in while the load was out is newer than it. A reload for another window's change
    // (#475) also leaves edits made while it was out; their save meets the 409.
    const keepsEdits = () =>
      vaultWriteRef.current !== writesAtStart || (vaultReloadKey > 0 && vaultIsDirtyRef.current);

    async function loadSavedVault() {
      setIsLoadingProfileVault(true);
      try {
        const vault = await loadProfileVault();
        if (!isCurrent || keepsEdits()) {
          return;
        }

        const nextOwnedCards = vault.items.map(ownedVaultCardFromProfileVaultEntry);
        setSavedOwnedCards(nextOwnedCards);
        setOwnedCards(nextOwnedCards);
        setSavedVaultVersion(vault.version);
        setIsWorkspaceVaultLoaded(true);
        setProfileVaultError(null);
      } catch (caught) {
        if (!isCurrent || keepsEdits()) {
          return;
        }

        setSavedOwnedCards([]);
        setOwnedCards([]);
        setSavedVaultVersion(null);
        setIsWorkspaceVaultLoaded(false);
        setProfileVaultError(safeVaultPersistenceError(caught, "We could not load your Vault."));
      } finally {
        if (isCurrent) {
          setIsLoadingProfileVault(false);
        }
      }
    }

    void loadSavedVault();
    return () => {
      isCurrent = false;
    };
  }, [isSeasonWorkspace, vaultReloadKey]);

  // Other PSL pages and windows (#475): an Import window's imports, and Weekly Add saves, which change season holds.
  useAnnouncements((message) => {
    // An Import window this page opened opens one of its decks here: a season deck in the season's modules,
    // any other in the profile ones.
    if (message.type === "open-deck" && message.pageId === PAGE_ID) {
      if (isSeasonWorkspace ? Boolean(seasonId) && message.seasonId === seasonId : message.seasonId === undefined) {
        // The window closes only once this page shows the deck with its cards; a refusal keeps it open (#755).
        void openDeckForWindow(message.deckId).then((answer) => answerOpenerRequest(message, answer));
      }
      return;
    }
    // A deck renamed in another page or window (#466): only its name changes here, never its cards or draft.
    if (message.type === "deck-renamed") {
      if (isSeasonWorkspace ? Boolean(seasonId) && message.seasonId === seasonId : message.seasonId === undefined) {
        setDecks((currentDecks) =>
          currentDecks.map((deck) => (deck.deckId === message.deckId ? { ...deck, name: message.name } : deck))
        );
        if (areDecksLoaded) {
          void settleDeckNames();
        }
      }
      return;
    }
    if (isSeasonWorkspace) {
      return;
    }
    if (message.type === "vault-changed" || message.type === "season-pool-changed") {
      // Unsaved edits stay; their save is refused (409) against the changed Vault, as with any other change.
      if (!vaultIsDirty) {
        setVaultReloadKey((key) => key + 1);
      }
    } else if (message.type === "profile-deck-imported") {
      addImportedDeck(message.deck);
    } else if (message.type === "vault-draft-query" && message.pageId === PAGE_ID) {
      announce({ dirty: vaultIsDirty, pageId: PAGE_ID, type: "vault-draft" });
    } else if (message.type === "reload-page" && message.pageId === PAGE_ID) {
      // An Import window this page opened could not tell whether its import went through (#755).
      answerOpenerRequest(message);
      window.location.reload();
    }
  });

  // Leaving or closing the page drops its unsaved Vault changes, so an Import window stops waiting on them (#755).
  useEffect(() => {
    if (isSeasonWorkspace) {
      return;
    }
    const announceClean = () => announce({ dirty: false, pageId: PAGE_ID, type: "vault-draft" });
    window.addEventListener("pagehide", announceClean);
    return () => {
      window.removeEventListener("pagehide", announceClean);
      announceClean();
    };
  }, [isSeasonWorkspace]);

  // An Import window this page opened waits on unsaved Vault edits before a Vault import, as the in-page one does.
  useEffect(() => {
    if (!isSeasonWorkspace) {
      announce({ dirty: vaultIsDirty, pageId: PAGE_ID, type: "vault-draft" });
    }
  }, [isSeasonWorkspace, vaultIsDirty]);

  useEffect(() => {
    // An unloaded pool loads fresh when its pane opens, so only a loaded or loading one re-fetches.
    if (isSeasonWorkspace && (isWorkspaceVaultLoaded || isLoadingProfileVault) && seasonId && currentUserId) {
      void loadSeasonPool(seasonId, currentUserId);
    }
    if (changedDeckIds.length > 0) {
      // A deck with unsaved edits, or whose own save is out, keeps its cards and is marked instead (#534, #810).
      const editedDeckIds = decks
        .filter(
          (deck) =>
            changedDeckIds.includes(deck.deckId) &&
            deck.isLoaded &&
            (!deckCardsMatch(deck.cards, deck.savedCards) || savingDeckIdsRef.current.has(deck.deckId))
        )
        .map((deck) => deck.deckId);
      const reloadedDeckIds = changedDeckIds.filter((deckId) => !editedDeckIds.includes(deckId));
      setDeckChanges((changes) => ({
        ...changes,
        ...Object.fromEntries(
          changedDeckIds.map((deckId) => [deckId, editedDeckIds.includes(deckId) ? WEEKLY_ADD_CHANGED_DECK : undefined])
        )
      }));
      // The save moved or removed copies in these decks (#335): each loads again, the open one now.
      // Any load or save of a changed deck sent before this may answer with its older cards, open deck or not.
      for (const deckId of changedDeckIds) {
        deckDetailRequestRef.current[deckId] = (deckDetailRequestRef.current[deckId] ?? 0) + 1;
      }
      setDecks((currentDecks) =>
        currentDecks.map((deck) =>
          reloadedDeckIds.includes(deck.deckId) ? { ...deck, cards: [], isLoaded: false, savedCards: [] } : deck
        )
      );
      // Their loads made stale here never end their spinner; the open one loads again now, so it keeps its spinner.
      setLoadingDeckIds((deckIds) =>
        deckIds.filter((deckId) => !reloadedDeckIds.includes(deckId) || deckId === activeDeckId)
      );
      if (activeDeckId && reloadedDeckIds.includes(activeDeckId)) {
        void ensureDeckDetailLoaded(activeDeckId, { reload: true });
      }
    }
  // Runs only when the season page asks for a reload, not on every pool or session change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolReloadKey]);

  useEffect(() => {
    setDeckSearchQuery("");
    setDeckSelectedSetCodes([]);
    setDeckSelectedManaColors([]);
    setDeckSelectedRarities([]);
    setDeckSelectedManaValues([]);
    setOpenDeckFilter(null);
    setDeckExpandedSetGroups([]);
    setDeckSetFilterQuery("");
    setDeckSelectedCardIds([]);
  }, [
    activeDeckId,
    setDeckExpandedSetGroups,
    setDeckSearchQuery,
    setDeckSelectedManaColors,
    setDeckSelectedManaValues,
    setDeckSelectedRarities,
    setDeckSelectedSetCodes,
    setDeckSetFilterQuery,
    setOpenDeckFilter
  ]);

  // The card pop-up counts the owned list and opens decks from its tags, so it loads whichever is missing.
  useEffect(() => {
    if (selectedCard) {
      void ensureWorkspaceVaultLoaded();
      void ensureDecksLoaded();
    }
  // Runs when a card opens, not on every load-state change.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCard]);

  // A Collection's count, sets and value follow the saved Vault (#283): after each saved change the library's
  // counts and the open Collection's detail load again. Its cards already follow from savedOwnedCards.
  const collectionsVaultRef = useRef(savedOwnedCards);
  // Only the latest saved change's deck list is taken: an earlier one answering late has older counts.
  const collectionsRefreshRef = useRef(0);
  useEffect(() => {
    if (collectionsVaultRef.current === savedOwnedCards) {
      return;
    }
    collectionsVaultRef.current = savedOwnedCards;
    if (isSeasonWorkspace || !decks.some((deck) => deck.isCollection)) {
      return;
    }
    collectionsRefreshRef.current += 1;
    const refresh = collectionsRefreshRef.current;
    void loadProfileDecks()
      .then((profileDecks) => {
        if (collectionsRefreshRef.current === refresh) {
          setDecks((currentDecks) => mergeProfileDeckSummaries(currentDecks, profileDecks));
        }
      })
      // The counts stay as they were until the next load.
      .catch(() => undefined);
    if (activeDeck?.isCollection) {
      void ensureDeckDetailLoaded(activeDeck.deckId, { reload: true });
    }
  // Runs on a saved Vault change only; it reads the decks open at that moment.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedOwnedCards]);

  // Answers as ensureDeckDetailLoaded does.
  function openDeck(deckId: string): Promise<string | null | undefined> {
    panes.viewChanged();
    setActiveDeckId(deckId);
    setDeckPaneView("workspace");
    setDeckSelectedCardIds([]);
    // A Collection has no draft and follows the saved Vault, so it is read again each time it opens (#283).
    return ensureDeckDetailLoaded(deckId, { reload: decks.some((deck) => deck.deckId === deckId && deck.isCollection) });
  }

  // An Import window's Open Deck (#755): yes ({}) once the deck shows here with its cards. This page may have missed the
  // import's announcement (it showed another page then), so a deck it doesn't know is loaded by its id first; one it
  // can't load opens nothing.
  async function openDeckForWindow(deckId: string): Promise<Pick<OpenerReply, "refused" | "unconfirmed">> {
    // Only the newest Open Deck answers yes, with its deck shown: a newer one, the deck left for its library, another
    // deck opened or deleted, a pane switching module, or this workspace closing makes it stale (#755, AID-681).
    const isLive = (view: number) => isMountedRef.current && panes.view() === view;
    if (decks.some((deck) => deck.deckId === deckId)) {
      const loaded = showDeck(deckId);
      const view = panes.view();
      const outcome = await loaded;
      if (outcome === undefined && isLive(view)) {
        return {};
      }
      // A failed load opened nothing. Otherwise the deck may well show: a change in the other pane makes it stale too,
      // and so does a load another one overtook (null), so this page can only say it can't confirm (#797).
      return typeof outcome === "string" ? { refused: true } : { refused: true, unconfirmed: true };
    }
    // Import windows make profile decks only.
    if (isSeasonWorkspace) {
      return { refused: true };
    }
    // Taken before the load, so an older Open Deck still loading is stale from now on.
    panes.viewChanged();
    const view = panes.view();
    try {
      const detail = await loadProfileDeck(deckId);
      // A stale one neither adds the deck nor shows it, so it never lands in panes that changed meanwhile. The player may
      // have opened that deck from the library since, so this page can only say it can't confirm (#797).
      if (!isLive(view)) {
        return { refused: true, unconfirmed: true };
      }
      setDecks((currentDecks) => {
        const knownDeck = currentDecks.find((deck) => deck.deckId === deckId);
        if (knownDeck?.isLoaded) {
          return currentDecks;
        }
        const loadedDeck = profileVaultDeckFromDetail(knownDeck ?? profileVaultDeckFromSummary(detail), detail);
        return knownDeck
          ? currentDecks.map((deck) => (deck.deckId === deckId ? loadedDeck : deck))
          : [...currentDecks, loadedDeck];
      });
    } catch {
      return { refused: true };
    }
    void showDeck(deckId);
    return {};
  }

  // The import returns the whole saved Vault; taking it as saved and draft, like the first load,
  // keeps the next full-replacement save from dropping the imported cards.
  function takeImportedVault(vault: ProfileVaultDetail) {
    vaultWriteRef.current += 1;
    const nextOwnedCards = vault.items.map(ownedVaultCardFromProfileVaultEntry);
    setSavedOwnedCards(nextOwnedCards);
    setOwnedCards(nextOwnedCards);
    // The import changed the Vault, so the next save is checked against its version.
    setSavedVaultVersion(vault.version);
    setIsWorkspaceVaultLoaded(true);
    setProfileVaultError(null);
  }

  // The deck list stays unloaded if it was, as after a create (#936): the wizard opens from the Vault pane before
  // the Decks pane ever loads, and that load merges this deck in by id. Other decks and their drafts stay as they are.
  function addImportedDeck(summary: ProfileDeckSummary) {
    setDecks((currentDecks) => [...currentDecks, profileVaultDeckFromSummary(summary)]);
  }

  function openImportedDeck(deckId: string) {
    setIsImportWizardOpen(false);
    showDeck(deckId);
  }

  function openDeckFromCardInspector(deckId: string) {
    setSelectedCard(null);
    showDeck(deckId);
  }

  // The stored Season Pool row a card shows, as the pool holds it now (#334).
  function poolEntryOf(card: VaultCardSummary | null) {
    return isSeasonWorkspace && card && "ownershipId" in card
      ? ownedCards.find((owned) => owned.ownershipId === card.ownershipId)?.poolEntry
      : undefined;
  }

  // ‹ Decks: the deck editor is left, so a window's Open Deck still loading has no deck shown any more (#755).
  function showDeckLibrary() {
    panes.viewChanged();
    setDeckPaneView("home");
  }

  // The deck takes the pane that isn't showing the Vault, unless one already shows Decks.
  function showDeck(deckId: string): Promise<string | null | undefined> {
    const openDeckPane: VaultPane | null =
      panes.module("left") === "Deck" ? "left" : panes.module("right") === "Deck" ? "right" : null;
    const deckPane = openDeckPane ?? (panes.module("left") === "Vault" ? "right" : "left");
    if (!openDeckPane) {
      panes.open(deckPane, "Deck");
    }
    panes.show(deckPane);
    return openDeck(deckId);
  }

  function sourceFilterStateForModule(
    module: Extract<VaultModule, "Search" | "Vault">
  ): VaultCardFilterState<VaultCardOrder> {
    return module === "Search" ? searchFilters : vaultFilters;
  }

  function clearModuleSelection(module: VaultModule) {
    switch (module) {
      case "Search":
        setSearchSelectedCardIds([]);
        searchFilters.setOpenFilter(null);
        return;
      case "Vault":
        setVaultSelectedCardIds([]);
        vaultFilters.setOpenFilter(null);
        return;
      case "Deck":
        setDeckSelectedCardIds([]);
        setOpenDeckFilter(null);
    }
  }

  // A module opening in a pane (the page clears the module it replaces): it starts unselected, and loads.
  function prepareModule(module: VaultModule) {
    clearModuleSelection(module);

    if (module === "Deck") {
      setDeckPaneView("home");
      void ensureDecksLoaded();
      if (isSeasonWorkspace) {
        void ensureWorkspaceVaultLoaded();
      }
    }

    if (module === "Vault" && isSeasonWorkspace) {
      void ensureWorkspaceVaultLoaded();
    }
  }

  async function ensureWorkspaceVaultLoaded() {
    if (!isSeasonWorkspace) {
      return;
    }

    if (isWorkspaceVaultLoaded || isLoadingProfileVault) {
      return;
    }

    if (!seasonId || !currentUserId) {
      setProfileVaultError("We could not determine which Season Pool to load.");
      return;
    }

    setIsLoadingProfileVault(true);
    setProfileVaultError(null);
    await loadSeasonPool(seasonId, currentUserId);
  }

  // Also re-fetches a loaded pool in place, without the loading state, so the pool grid stays up.
  // Only the latest load commits, success or failure; an older one that answers late changes nothing.
  async function loadSeasonPool(poolSeasonId: string, ownerUserId: string) {
    const request = ++seasonPoolRequestRef.current;
    const isLatest = () => seasonPoolRequestRef.current === request;
    isSeasonPoolLoadOutRef.current = true;
    try {
      const entries = await loadCompleteCardPool(poolSeasonId, ownerUserId);
      if (!isLatest()) {
        return;
      }
      const nextOwnedCards = entries.map(ownedVaultCardFromSeasonCardPoolEntry);
      setSavedOwnedCards(nextOwnedCards);
      setOwnedCards(nextOwnedCards);
      setIsWorkspaceVaultLoaded(true);
    } catch (caught) {
      if (!isLatest()) {
        return;
      }
      setSavedOwnedCards([]);
      setOwnedCards([]);
      setIsWorkspaceVaultLoaded(false);
      setProfileVaultError(
        safeVaultPersistenceError(caught, "We could not load this Season Pool.")
      );
    } finally {
      // A reload that overtakes the first load also ends that load's loading state.
      if (isLatest()) {
        isSeasonPoolLoadOutRef.current = false;
        setIsLoadingProfileVault(false);
      }
    }
  }

  // Change finish in a Season Pool card's pop-up (#334): the two rows it answers with replace or join the
  // loaded pool, so the pool updates without a reload.
  async function changePoolFinish(entry: CardPoolEntry, toFinish: CardFinish, quantity: number) {
    setIsChangingPoolFinish(true);
    try {
      const change = await changeCardPoolFinish({
        cardPrintingId: entry.card.id,
        fromFinish: entry.finish,
        quantity,
        seasonId: entry.seasonId,
        toFinish
      });
      setSavedOwnedCards((cards) => withChangedPoolRows(cards, change));
      setOwnedCards((cards) => withChangedPoolRows(cards, change));
      // Other open pages and windows of the season load its pool again, as after a Weekly Add save (#523).
      announce({ deckIds: [], seasonId: entry.seasonId, type: "season-pool-changed" });
      // A load still out may have read the pool before this change: a fresh load replaces it and ends its loading.
      if (isSeasonPoolLoadOutRef.current && seasonId && currentUserId) {
        void loadSeasonPool(seasonId, currentUserId);
      }
    } finally {
      setIsChangingPoolFinish(false);
    }
  }

  async function ensureDecksLoaded() {
    if (areDecksLoaded || isLoadingDecks) {
      return;
    }

    if (isSeasonWorkspace && (!seasonId || !currentUserId)) {
      setDeckError("We could not determine which season decks to load.");
      return;
    }

    setIsLoadingDecks(true);
    setDeckError(null);
    try {
      if (isSeasonWorkspace) {
        const seasonDecks = await loadSeasonDecks(seasonId!, currentUserId!);
        setDecks((currentDecks) => mergeSeasonDeckSummaries(currentDecks, seasonDecks));
      } else {
        const profileDecks = await loadProfileDecks();
        setDecks((currentDecks) => mergeProfileDeckSummaries(currentDecks, profileDecks));
      }
      setAreDecksLoaded(true);
    } catch (caught) {
      setDeckError(safeDeckPersistenceError(caught, "We could not load your decks."));
    } finally {
      setIsLoadingDecks(false);
    }
  }

  // Answers undefined once the deck is loaded, this load's failure message, which the cover gallery shows (#467), or
  // null when a newer load of the deck overtook it, so its outcome is that load's (#755).
  async function ensureDeckDetailLoaded(deckId: string, { reload = false } = {}): Promise<string | null | undefined> {
    const deck = decks.find((candidate) => candidate.deckId === deckId);
    if (!deck || (!reload && deck.isLoaded)) {
      return;
    }
    // Latest load wins per deck: a reload after a Weekly Add save overtakes a load sent before it.
    const request = (deckDetailRequestRef.current[deckId] ?? 0) + 1;
    deckDetailRequestRef.current[deckId] = request;
    deckDetailLoadOutRef.current[deckId] = request;
    const isLatest = () => deckDetailRequestRef.current[deckId] === request;
    // Only the latest load settles the cards dropped while the deck loaded: it adds them, or a failure drops them.
    const takeDroppedCards = () => {
      const droppedCards = droppedDeckCardsRef.current[deckId] ?? [];
      delete droppedDeckCardsRef.current[deckId];
      delete deckDetailLoadOutRef.current[deckId];
      return droppedCards;
    };
    const takeLoadedDeck = (loadedDeck: (currentDeck: VaultDeck) => VaultDeck) => {
      const droppedCards = takeDroppedCards();
      // A deck that can't change now loads only its saved cards (#914).
      const addedCards = seasonDeckLockReason() ? [] : droppedCards;
      setDecks((currentDecks) =>
        currentDecks.map((currentDeck) =>
          currentDeck.deckId === deckId ? deckWithCardsAdded(loadedDeck(currentDeck), addedCards) : currentDeck
        )
      );
    };

    if (isSeasonWorkspace) {
      await ensureWorkspaceVaultLoaded();
      if (!isLatest()) {
        return null;
      }
      if (!seasonId || !deck.ownerUserId) {
        takeDroppedCards();
        const message = "We could not load this season deck.";
        setDeckError(message, deckId);
        return message;
      }
    }

    setLoadingDeckIds((deckIds) => (deckIds.includes(deckId) ? deckIds : [...deckIds, deckId]));
    // Only this deck's own failure goes; another deck's stays until that deck loads again.
    setDeckErrors((errors) => errors.filter((error) => error.deckId && error.deckId !== deckId));
    try {
      if (isSeasonWorkspace) {
        const detail = await loadSeasonDeck(seasonId!, deck.ownerUserId!, deckId);
        if (!isLatest()) {
          return null;
        }
        takeLoadedDeck((currentDeck) => seasonVaultDeckFromDetail(currentDeck, detail));
      } else {
        const detail = await loadProfileDeck(deckId);
        if (!isLatest()) {
          return null;
        }
        takeLoadedDeck((currentDeck) => profileVaultDeckFromDetail(currentDeck, detail));
      }
    } catch (caught) {
      if (!isLatest()) {
        return null;
      }
      takeDroppedCards();
      const message = safeDeckPersistenceError(caught, "We could not load this deck.");
      setDeckError(message, deckId);
      return message;
    } finally {
      if (isLatest()) {
        setLoadingDeckIds((deckIds) => deckIds.filter((loadingDeckId) => loadingDeckId !== deckId));
      }
    }
  }

  // A deck takes cards only once its detail is loaded, so a save never sends a list missing its saved cards (#440).
  // Cards dropped before then wait for its load already out, or start one.
  function addCardsToDeck(deckId: string, cardsToAdd: VaultCardSummary[]) {
    const targetDeck = decks.find((deck) => deck.deckId === deckId);
    // The drop counts as handled, so a dragged Vault card stays in the Vault.
    const refusal = deckAddRefusal(targetDeck);
    if (refusal) {
      setDeckError(refusal);
      return;
    }
    if (targetDeck?.isLoaded === false) {
      droppedDeckCardsRef.current[deckId] = [...(droppedDeckCardsRef.current[deckId] ?? []), ...cardsToAdd];
      if (deckDetailLoadOutRef.current[deckId] !== (deckDetailRequestRef.current[deckId] ?? 0)) {
        void ensureDeckDetailLoaded(deckId);
      }
      return;
    }
    setDecks((currentDecks) =>
      currentDecks.map((deck) => (deck.deckId === deckId ? deckWithCardsAdded(deck, cardsToAdd) : deck))
    );
  }

  // Why a deck takes no added cards, for a drop and an Add button (#935): a Collection's come from the Vault, and a
  // locked season's decks never change.
  function deckAddRefusal(deck: VaultDeck | undefined): string | null {
    if (deck?.isCollection) {
      return `${deck.name} is a Collection: its cards come from your Vault, so add them there.`;
    }
    return seasonDeckLockReason();
  }

  // An Add button's refusal (#935): a drop's, and a deck whose cards haven't loaded. A drop on that deck waits for them,
  // or drops them when the load fails, where a phone shows neither, so an Add refuses and says why. As such a drop
  // does, it asks for the deck again unless a load is out, so a later Add finds it loaded.
  function deckAddButtonRefusal(deck: VaultDeck): string | null {
    const refusal = deckAddRefusal(deck);
    if (refusal || deck.isLoaded !== false) {
      return refusal;
    }
    const loadError = deckErrors.filter((error) => error.deckId === deck.deckId).at(-1)?.message;
    if (deckDetailLoadOutRef.current[deck.deckId] !== (deckDetailRequestRef.current[deck.deckId] ?? 0)) {
      void ensureDeckDetailLoaded(deck.deckId);
    }
    return loadError ?? `${deck.name} is still loading. Try again in a moment.`;
  }

  function openCreateDeckDialog() {
    setDeckNameDraft("");
    setDeckSizeDraft(40);
    setCollectionSetCodesDraft([]);
    setIsCreateDeckDialogOpen(true);
  }

  function closeCreateDeckDialog() {
    setIsCreateDeckDialogOpen(false);
    setDeckNameDraft("");
    setDeckSizeDraft(40);
    setCollectionSetCodesDraft([]);
  }

  function openDeleteSelectedDeckCardsDialog() {
    deleteSelectedDeckCardStacks();
  }

  async function createDeck(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextDeckName = deckNameDraft.trim();
    const isCollection = !isSeasonWorkspace && deckSizeDraft === "collection";
    if (!nextDeckName || (isCollection && collectionSetCodesDraft.length === 0)) {
      return;
    }

    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not create a season deck right now.");
      return;
    }

    setDeckError(null);
    setDeckSuccess(null);
    confirmAction({
      confirmLabel: "Create deck",
      message: `Create ${isCollection ? "Collection" : "deck"} ${nextDeckName}?`,
      run: () => {
        refuseLockedDeckChange();
        return createDeckNamed(nextDeckName);
      },
      success: `${isCollection ? "Collection" : "Deck"} ${nextDeckName} created.`,
      title: "Create deck"
    });
  }

  async function createDeckNamed(nextDeckName: string) {
    try {
      const nextDeck = await loadCreatedDeck(
        isSeasonWorkspace
          ? seasonVaultDeckFromSummary(await createSeasonDeck(seasonId!, { name: nextDeckName }))
          : profileVaultDeckFromSummary(
              await createProfileDeck(
                deckSizeDraft === "collection"
                  ? {
                      collectionSetIds: availableSets
                        .filter((set) => collectionSetCodesDraft.includes(set.code))
                        .map((set) => set.id),
                      name: nextDeckName
                    }
                  : { minimumLegalCardCount: deckSizeDraft, name: nextDeckName }
              )
            )
      );
      // The list stays as loaded as it was: one that failed loads on the next Decks open and keeps this deck (#936).
      setDecks((currentDecks) => [...currentDecks, nextDeck]);
      panes.viewChanged();
      setActiveDeckId(nextDeck.deckId);
      setDeckPaneView("workspace");
      closeCreateDeckDialog();
    } catch (caught) {
      throw new Error(safeDeckPersistenceError(caught, "We could not create this deck."));
    }
  }

  // A new deck's detail brings the version its first save sends (#810), and a new Collection's sets and value (#283).
  async function loadCreatedDeck(createdDeck: VaultDeck): Promise<VaultDeck> {
    try {
      return isSeasonWorkspace
        ? seasonVaultDeckFromDetail(
            createdDeck,
            await loadSeasonDeck(seasonId!, createdDeck.ownerUserId!, createdDeck.deckId)
          )
        : profileVaultDeckFromDetail(createdDeck, await loadProfileDeck(createdDeck.deckId));
    } catch {
      // It was made; opening it or adding a card to it loads the detail again.
      return createdDeck;
    }
  }

  async function handleSaveDeck() {
    // The save replaces the whole deck, so a deck whose saved cards never loaded is never sent (#440).
    if (!activeDeck?.isLoaded) {
      return;
    }

    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not save this season deck.");
      return;
    }

    const sentCards = activeDeck.cards;
    const sentDetailRequest = deckDetailRequestRef.current[activeDeck.deckId] ?? 0;
    const takeSavedDeck = (savedDeck: (currentDeck: VaultDeck) => VaultDeck) => {
      // A Weekly Add changed the deck while this save was out, so the answer may hold its cards from before that (#335).
      const answerMayBeOld = (deckDetailRequestRef.current[activeDeck.deckId] ?? 0) !== sentDetailRequest;
      // Once a read finds the season archived, its decks are only what the server saved (#914): the reset to the cards
      // saved before this one is no edit to keep.
      const isArchived = isSeasonArchivedRef.current === true;
      if (
        answerMayBeOld &&
        (isArchived || decksRef.current.find((deck) => deck.deckId === activeDeck.deckId)?.cards === sentCards)
      ) {
        reloadDeck(activeDeck.deckId);
        return;
      }
      // Cards changed while the save ran stay on the deck as unsaved changes; on an old answer the deck stays marked.
      setDecks((currentDecks) =>
        currentDecks.map((currentDeck) => {
          if (currentDeck.deckId !== activeDeck.deckId) {
            return currentDeck;
          }
          const nextDeck = savedDeck(currentDeck);
          return currentDeck.cards === sentCards || isArchived ? nextDeck : { ...nextDeck, cards: currentDeck.cards };
        })
      );
      if (!answerMayBeOld) {
        setDeckChanges((changes) => ({ ...changes, [activeDeck.deckId]: undefined }));
      }
    };
    setIsSavingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    savingDeckIdsRef.current.add(activeDeck.deckId);
    try {
      const cards = saveDeckCardsFromDraft(sentCards.map(deckDraftCardFromDeckCard));
      if (isSeasonWorkspace) {
        const detail = await saveSeasonDeckCards(seasonId!, activeDeck.deckId, cards, activeDeck.version);
        takeSavedDeck((currentDeck) => seasonVaultDeckFromDetail(currentDeck, detail));
      } else {
        const detail = await saveProfileDeckCards(activeDeck.deckId, cards, activeDeck.version);
        takeSavedDeck((currentDeck) => profileVaultDeckFromDetail(currentDeck, detail));
      }
      setDeckSuccess("Deck saved.");
    } catch (caught) {
      if (
        caught instanceof ApiClientError &&
        (caught.error?.code === "profile_deck_stale" || caught.error?.code === "season_deck_stale")
      ) {
        setDeckChanges((changes) => ({ ...changes, [activeDeck.deckId]: REFUSED_SAVE_CHANGED_DECK }));
      }
      throw new Error(safeDeckPersistenceError(caught, "We could not save this deck."));
    } finally {
      savingDeckIdsRef.current.delete(activeDeck.deckId);
      setIsSavingDeck(false);
    }
  }

  // Drops the draft of a deck that changed on the server and loads the deck it holds (#534).
  function reloadDeck(deckId: string) {
    setDeckChanges((changes) => ({ ...changes, [deckId]: undefined }));
    setDecks((currentDecks) =>
      currentDecks.map((deck) => (deck.deckId === deckId ? { ...deck, cards: [], isLoaded: false, savedCards: [] } : deck))
    );
    void ensureDeckDetailLoaded(deckId, { reload: true });
  }

  function discardDeckDraft() {
    if (!activeDeck) {
      return;
    }

    // Its saved cards are from before the deck changed (#534).
    if (deckChangesRef.current[activeDeck.deckId]) {
      reloadDeck(activeDeck.deckId);
    } else {
      setDecks((currentDecks) =>
        currentDecks.map((currentDeck) =>
          currentDeck.deckId === activeDeck.deckId
            ? { ...currentDeck, cards: cloneDeckCards(currentDeck.savedCards) }
            : currentDeck
        )
      );
    }
    setDeckSelectedCardIds([]);
  }

  async function handleCopyDeck(deckToCopy: VaultDeck) {
    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not copy this season deck.");
      return;
    }

    setIsCopyingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    try {
      const copiedDeck = isSeasonWorkspace
        ? seasonVaultDeckFromSummary(await copySeasonDeck(seasonId!, deckToCopy.deckId))
        : profileVaultDeckFromSummary(await copyProfileDeck(deckToCopy.deckId));
      // The copy loads its cards from the server, which made it: the source's cards here may predate a Weekly Add (#534).
      setDecks((currentDecks) => [...currentDecks, copiedDeck]);
      setDeckSuccess("Deck copied.");
    } catch (caught) {
      throw new Error(safeDeckPersistenceError(caught, "We could not copy this deck."));
    } finally {
      setIsCopyingDeck(false);
    }
  }

  async function handleDeleteDeck(deckToDelete: VaultDeck) {
    if (isSeasonWorkspace && !seasonId) {
      setDeckError("We could not delete this season deck.");
      return;
    }

    setIsDeletingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    try {
      if (isSeasonWorkspace) {
        await deleteSeasonDeck(seasonId!, deckToDelete.deckId);
      } else {
        await deleteProfileDeck(deckToDelete.deckId);
      }
      setDecks((currentDecks) =>
        currentDecks.filter((currentDeck) => currentDeck.deckId !== deckToDelete.deckId)
      );
      // A load of the deck still out is stale now, so its late failure can't come back for a deck that is gone.
      deckDetailRequestRef.current[deckToDelete.deckId] = (deckDetailRequestRef.current[deckToDelete.deckId] ?? 0) + 1;
      delete deckDetailLoadOutRef.current[deckToDelete.deckId];
      delete droppedDeckCardsRef.current[deckToDelete.deckId];
      setLoadingDeckIds((deckIds) => deckIds.filter((deckId) => deckId !== deckToDelete.deckId));
      setDeckErrors((errors) => errors.filter((error) => error.deckId !== deckToDelete.deckId));
      if (activeDeckId === deckToDelete.deckId) {
        panes.viewChanged();
        setActiveDeckId(null);
        setDeckPaneView("home");
      }
      setDeckSuccess("Deck deleted.");
    } catch (caught) {
      throw new Error(safeDeckPersistenceError(caught, "We could not delete this deck."));
    } finally {
      setIsDeletingDeck(false);
    }
  }

  // Deck actions confirm first (#361); their success messages stay the deck toasts set above.
  function openDeleteDeckDialog(deckToDelete: VaultDeck) {
    confirmAction({
      confirmLabel: "Delete deck",
      danger: true,
      message: `Delete ${deckToDelete.name}? This removes the full deck and its current draft cards. ${CANNOT_UNDO}`,
      run: () => {
        refuseLockedDeckChange();
        return handleDeleteDeck(deckToDelete);
      },
      title: `Delete ${deckToDelete.name}`
    });
  }

  function confirmSaveDeck() {
    if (!activeDeck) {
      return;
    }
    confirmAction({
      confirmLabel: "Save Deck",
      message:
        `Save ${activeDeck.name}? ${deckDraftChanges(activeDeck.savedCards, activeDeck.cards)}` +
        (activeDeckChange
          ? ` ${activeDeckChange}, so this save may be refused. Reload on the deck shows the change.`
          : ""),
      run: () => {
        refuseLockedDeckChange();
        return handleSaveDeck();
      },
      title: "Save Deck"
    });
  }

  function confirmDiscardDeck() {
    if (!activeDeck) {
      return;
    }
    confirmAction({
      confirmLabel: "Discard Deck",
      danger: true,
      message: `Discard your unsaved changes to ${activeDeck.name}?`,
      run: discardDeckDraft,
      success: "Deck changes discarded.",
      title: "Discard Deck"
    });
  }

  function openDeckExportFor(deck: VaultDeck) {
    setExportDialog({
      asCollection: deck.isCollection,
      name: deck.name,
      note: unsavedChangesLeftOut(deck).trim(),
      target:
        isSeasonWorkspace && seasonId
          ? { kind: "season-deck", seasonId, deckId: deck.deckId }
          : { kind: "profile-deck", deckId: deck.deckId }
    });
  }

  // Copy and Export work from the deck the server holds, without its unsaved changes (#548).
  function unsavedChangesLeftOut(deck: VaultDeck) {
    return deckCardsMatch(deck.cards, deck.savedCards)
      ? ""
      : ` Your unsaved changes to ${deck.name} are not included. Save first to include them.`;
  }

  function confirmCopyDeck(deckToCopy: VaultDeck) {
    confirmAction({
      confirmLabel: "Copy Deck",
      message: `Copy ${deckToCopy.name} into a new deck?${unsavedChangesLeftOut(deckToCopy)}`,
      run: () => {
        refuseLockedDeckChange();
        return handleCopyDeck(deckToCopy);
      },
      title: "Copy Deck"
    });
  }

  const renamingDeck = renameDraft ? decks.find((deck) => deck.deckId === renameDraft.deckId) ?? null : null;
  const renameIsUnsaved = renamingDeck !== null && renameDraft !== null && renameDraft.name.trim() !== renamingDeck.name;

  // A typed, unsaved name is never dropped silently (AID-414): Rename on its deck takes it to the new place,
  // and Rename on another deck asks first, as leaving does (#361).
  function startDeckRename(deckToRename: VaultDeck, inHeader: boolean) {
    const startNew = () =>
      setRenameDraft({ deckId: deckToRename.deckId, error: null, inHeader, name: deckToRename.name });
    if (!renameDraft || !renameIsUnsaved || !renamingDeck) {
      startNew();
    } else if (renameDraft.deckId === deckToRename.deckId) {
      setRenameDraft({ ...renameDraft, inHeader });
    } else {
      confirmAction({
        cancelLabel: "Stay",
        confirmLabel: "Leave without saving",
        danger: true,
        message: leaveWarningMessage(`the name of ${renamingDeck.name}`),
        run: () => {
          startNew();
          return null;
        },
        title: "Leave without saving?"
      });
    }
  }

  function changeDeckRename(name: string) {
    setRenameDraft((draft) => (draft ? { ...draft, error: null, name } : draft));
  }

  // Cancel, Escape and closing drop the typed name.
  function cancelDeckRename() {
    setRenameDraft(null);
  }

  // Renames confirm first (#361); a refusal stays in the step and by the field, which keeps the typed name.
  function confirmDeckRename() {
    const nextName = renameDraft?.name.trim() ?? "";
    if (!renamingDeck || !nextName) {
      return;
    }
    if (nextName === renamingDeck.name) {
      setRenameDraft(null);
      return;
    }
    const deckToRename = renamingDeck;
    confirmAction({
      confirmLabel: "Rename deck",
      message: `Rename ${deckToRename.name} to ${nextName}?`,
      run: () => {
        refuseLockedDeckChange();
        return renameDeck(deckToRename, nextName);
      },
      title: "Rename deck"
    });
  }

  // Renames racing in other windows can answer or announce out of commit order (AID-414), so the names settle on
  // the server's deck list. Only names change: cards, card drafts and a typed name stay as they are.
  async function settleDeckNames() {
    if (isSeasonWorkspace && (!seasonId || !currentUserId)) {
      return;
    }
    const sequence = ++deckNameReloadRef.current;
    try {
      const summaries = isSeasonWorkspace
        ? await loadSeasonDecks(seasonId!, currentUserId!)
        : await loadProfileDecks();
      if (sequence !== deckNameReloadRef.current) {
        return;
      }
      const names = new Map(summaries.map((summary) => [summary.id, summary.name]));
      setDecks((currentDecks) =>
        currentDecks.map((deck) => {
          const name = names.get(deck.deckId);
          return name === undefined || name === deck.name ? deck : { ...deck, name };
        })
      );
    } catch {
      // The names already shown stay until the next load.
    }
  }

  async function renameDeck(deckToRename: VaultDeck, nextName: string) {
    if (isSeasonWorkspace && !seasonId) {
      throw new Error("We could not rename this season deck.");
    }
    setDeckError(null);
    setDeckSuccess(null);
    try {
      const renamed = isSeasonWorkspace
        ? await renameSeasonDeck(seasonId!, deckToRename.deckId, nextName)
        : await renameProfileDeck(deckToRename.deckId, nextName);
      // Only the name changes: the deck's cards and any unsaved draft of them stay.
      setDecks((currentDecks) =>
        currentDecks.map((deck) => (deck.deckId === renamed.id ? { ...deck, name: renamed.name } : deck))
      );
      setRenameDraft(null);
      void settleDeckNames();
      const isAnnounced = announce({
        deckId: renamed.id,
        name: renamed.name,
        seasonId: isSeasonWorkspace ? (seasonId ?? undefined) : undefined,
        type: "deck-renamed"
      });
      const renamedMessage = `Deck renamed to ${renamed.name}.`;
      return isAnnounced ? renamedMessage : `${renamedMessage} ${ANNOUNCEMENT_LOST_NOTE}`;
    } catch (caught) {
      const message = safeDeckPersistenceError(caught, "We could not rename this deck.");
      setRenameDraft((draft) => (draft?.deckId === deckToRename.deckId ? { ...draft, error: message } : draft));
      throw new Error(message);
    }
  }

  const coverDeck = coverDeckId ? decks.find((deck) => deck.deckId === coverDeckId) ?? null : null;

  // The gallery lists the deck's cards, so it loads them (#467).
  function openDeckCoverDialog(deckToCover: VaultDeck) {
    setCoverDeckId(deckToCover.deckId);
    void loadCoverDeckCards(deckToCover.deckId);
  }

  async function loadCoverDeckCards(deckId: string) {
    setCoverLoadError(null);
    const message = await ensureDeckDetailLoaded(deckId);
    if (message) {
      setCoverLoadError({ deckId, message });
    }
  }

  // A cover changes after the confirm step (#361); a refusal stays in the step, over the gallery.
  function confirmDeckCover(card: VaultCardSummary | null) {
    if (!coverDeck) {
      return;
    }
    const deckToCover = coverDeck;
    confirmAction({
      confirmLabel: "Change cover",
      message: card
        ? `Use ${card.name} as the cover of ${deckToCover.name}?`
        : `Use the default cover for ${deckToCover.name}?`,
      run: () => {
        refuseLockedDeckChange();
        return changeDeckCover(deckToCover, card?.cardId ?? null);
      },
      success: "Deck cover updated.",
      title: "Change cover"
    });
  }

  async function changeDeckCover(deckToCover: VaultDeck, cardPrintingId: string | null) {
    if (isSeasonWorkspace && !seasonId) {
      throw new Error("We could not change this deck's cover.");
    }
    try {
      const covered = isSeasonWorkspace
        ? await setSeasonDeckCover(seasonId!, deckToCover.deckId, cardPrintingId)
        : await setProfileDeckCover(deckToCover.deckId, cardPrintingId);
      // Only the cover changes: the deck's cards and any unsaved draft of them stay.
      setDecks((currentDecks) =>
        currentDecks.map((deck) =>
          deck.deckId === covered.id
            ? {
                ...deck,
                coverCardPrintingId: covered.coverCardPrintingId,
                keyCards: covered.keyCards,
                representativeCard: covered.representativeCard
              }
            : deck
        )
      );
      setCoverDeckId(null);
    } catch (caught) {
      throw new Error(safeDeckPersistenceError(caught, "We could not change this deck's cover."));
    }
  }

  function confirmExportDeck() {
    if (!activeDeck) {
      return;
    }
    confirmAction({
      confirmLabel: "Export to Profile",
      message: `Export ${activeDeck.name} to your profile decks?${unsavedChangesLeftOut(activeDeck)}`,
      run: handleExportDeck,
      title: "Export to Profile"
    });
  }

  async function handleExportDeck() {
    if (!isSeasonWorkspace || !activeDeck || !seasonId) {
      return;
    }

    setIsExportingDeck(true);
    setDeckError(null);
    setDeckSuccess(null);
    try {
      const exportedDeck = await exportSeasonDeckToProfile(seasonId, activeDeck.deckId);
      setDeckSuccess(`Exported to profile deck ${exportedDeck.name}.`);
      onDeckExported?.(exportedDeck);
    } catch (caught) {
      throw new Error(safeDeckPersistenceError(caught, "We could not export this season deck."));
    } finally {
      setIsExportingDeck(false);
    }
  }

    const {
    toggleSearchCardSelection,
    toggleVaultCardSelection,
    toggleDeckCardSelection,
    selectedSourceCardQuantity,
    adjustSourceCardQuantity,
    deleteVaultCard,
    deleteSelectedVaultCards,
    handleSaveVault,
    deleteDeckCardStack,
    deleteSelectedDeckCardStacks,
    selectAllVisibleSearchCards,
    selectAllVisibleVaultCards,
    selectAllVisibleDeckCards,
    startSourceCardDrag,
    startSourceCardPointerDrag,
    finishSourceCardDrag,
    startDeckCardDrag,
    startDeckCardPointerDrag,
    finishDeckCardDrag,
    finishUnhandledPointerDrag,
    finishUnhandledPointerDragAt,
    enterDeckDropTarget,
    leaveDeckDropTarget,
    enterVaultDropTarget,
    leaveVaultDropTarget,
    addSourceCardsToDeck,
    addSourceCardsToVault,
    dropSourceCardsIntoDeck,
    dropSourceCardsIntoVault,
    releaseSourceCardsIntoDeck,
    releaseSourceCardsIntoVault,
    cardDragIsOut,
    pointerDragMovedTo,
    refuseCardDrop,
    deckDropTargetClassName,
    vaultDropTargetClassName
  } = createVaultCardInteractions({
    activeDeck,
    activeDeckDropTargetId,
    activeVaultDropTargetPane,
    isSeasonWorkspace,
    refuseLockedDeckChange,
    ownedCards,
    paginatedSearchCards,
    searchSelectedCardIds,
    searchSelectedCardQuantities,
    setSearchSelectedCardIds,
    setSearchSelectedCardQuantities,
    vaultSelectedCardIds,
    vaultSelectedCardQuantities,
    setVaultSelectedCardIds,
    setVaultSelectedCardQuantities,
    deckSelectedCardIds,
    deckSelectedCardQuantities,
    setDeckSelectedCardIds,
    setDeckSelectedCardQuantities,
    setDeckDragSelectionIds,
    sourceDragSelectionIds,
    setSourceDragSelectionIds,
    setSourceDragModule,
    setActiveDeckDropTargetId,
    setActiveVaultDropTargetPane,
    sourceDragSelectionIdsRef,
    sourceDragModuleRef,
    sourceDropHandledRef,
    sourceDragFinishedRef,
    sourcePointerDragStartRef,
    deckDragSelectionIdsRef,
    deckDragFinishedRef,
    deckPointerDragStartRef,
    sourceDropModule,
    sourceDropTargetIsAvailable,
    vaultDropTargetIsAvailable,
    visibleSearchSelectionIds,
    visibleVaultSelectionIds,
    visibleDeckSelectionIds,
    currentVaultFilters,
    submittedVaultFilters,
    setSubmittedVaultFilters,
    setOwnedCards,
    setSavedOwnedCards,
    savedVaultVersion,
    setSavedVaultVersion,
    isWorkspaceVaultLoaded,
    setIsWorkspaceVaultLoaded,
    setProfileVaultError,
    vaultWriteRef,
    setVaultNotice,
    setIsSavingProfileVault,
    setVaultPage,
    confirmAction,
    setDecks,
    addCardsToDeck,
    setPaneModule: panes.set,
    paneModule: panes.module,
  });

  function confirmSaveVault() {
    confirmAction({
      confirmLabel: "Save Vault",
      message: `Save your Vault? ${profileVaultDraftChanges(savedOwnedCards, ownedCards)}`,
      run: handleSaveVault,
      success: "Vault saved.",
      title: "Save Vault"
    });
  }

function updateModuleSearchQuery(module: Extract<VaultModule, "Search" | "Vault">, value: string) {
    sourceFilterStateForModule(module).setQuery(value);
  }

  function toggleModuleSetCode(module: Extract<VaultModule, "Search" | "Vault">, setCode: string) {
    sourceFilterStateForModule(module).toggleSetCode(setCode);
  }

  function toggleModuleSetGroup(module: Extract<VaultModule, "Search" | "Vault">, sets: VaultSetSearchItem[]) {
    sourceFilterStateForModule(module).toggleSetGroup(sets);
  }

  function toggleDeckSetGroup(sets: VaultSetSearchItem[]) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleSetGroup(sets);
  }

  function toggleModuleExpandedSetGroup(module: Extract<VaultModule, "Search" | "Vault">, groupKey: string) {
    sourceFilterStateForModule(module).toggleExpandedSetGroup(groupKey);
  }

  function toggleDeckSetCode(setCode: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleSetCode(setCode);
  }

  function toggleDeckExpandedSetGroup(groupKey: string) {
    deckFilters.toggleExpandedSetGroup(groupKey);
  }

  function toggleModuleManaColor(module: Extract<VaultModule, "Search" | "Vault">, symbol: string) {
    sourceFilterStateForModule(module).toggleManaColor(symbol);
  }

  function toggleDeckManaColor(symbol: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleManaColor(symbol);
  }

  function toggleModuleRarity(module: Extract<VaultModule, "Search" | "Vault">, rarity: string) {
    sourceFilterStateForModule(module).toggleRarity(rarity);
  }

  function toggleDeckRarity(rarity: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleRarity(rarity);
  }

  function toggleModuleManaValue(module: Extract<VaultModule, "Search" | "Vault">, manaValue: string) {
    sourceFilterStateForModule(module).toggleManaValue(manaValue);
  }

  function toggleDeckManaValue(manaValue: string) {
    setDeckSelectedCardIds([]);
    deckFilters.toggleManaValue(manaValue);
  }

  function updateDeckSearchQuery(value: string) {
    setDeckSelectedCardIds([]);
    deckFilters.setQuery(value);
  }

  function toggleModuleFilter(module: Extract<VaultModule, "Search" | "Vault">, filter: VaultFilterFacet) {
    sourceFilterStateForModule(module).toggleFilter(filter);
  }

  function toggleDeckFilter(filter: VaultFilterFacet) {
    deckFilters.toggleFilter(filter);
  }

  function closeModuleFilter(module: Extract<VaultModule, "Search" | "Vault">, filter: VaultFilterFacet) {
    sourceFilterStateForModule(module).closeFilter(filter);
  }

  function closeDeckFilter(filter: VaultFilterFacet) {
    deckFilters.closeFilter(filter);
  }

  function clearModuleSetCodes(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearSetCodes();
  }

  function clearModuleManaColors(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearManaColors();
  }

  function clearModuleRarities(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearRarities();
  }

  function clearModuleManaValues(module: Extract<VaultModule, "Search" | "Vault">) {
    sourceFilterStateForModule(module).clearManaValues();
  }

  function updateModuleSetFilterQuery(module: Extract<VaultModule, "Search" | "Vault">, value: string) {
    sourceFilterStateForModule(module).setSetFilterQuery(value);
  }

  function searchModuleCards(module: Extract<VaultModule, "Search" | "Vault">) {
    if (module === "Search") {
      const searchFilters = currentSearchFilters;
      setSearchSelectedCardIds([]);
      setSubmittedSearchFilters(searchFilters);
      setSearchPage(1);
      sourceFilterStateForModule(module).setOpenFilter(null);
      void loadSearchCards(searchFilters, 1, searchPageSize, searchOrder);
      return;
    }

    setVaultSelectedCardIds([]);
    setSubmittedVaultFilters(currentVaultFilters);
    setVaultPage(1);
    sourceFilterStateForModule(module).setOpenFilter(null);
  }

  function resetModuleFilters(module: Extract<VaultModule, "Search" | "Vault">) {
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      searchFilters.resetFilters();
      setSubmittedSearchFilters(null);
      // A search still out when Reset is pressed answers to nothing.
      searchRequestRef.current += 1;
      setSearchResults(null);
      setIsSearchingSourceCards(false);
      setSourceSearchError(null);
      return;
    }

    setVaultSelectedCardIds([]);
    vaultFilters.resetFilters();
    setSubmittedVaultFilters(NO_VAULT_FILTERS);
  }

  // Like a new search: a selected land must not stay selected once hidden.
  function updateHideLands(next: boolean) {
    setVaultSelectedCardIds([]);
    setStoredHideLands(next);
    setVaultPage(1);
  }

  function resetDeckFilters() {
    setDeckSelectedCardIds([]);
    deckFilters.resetFilters();
  }

  function updateModulePageSize(
    module: Extract<VaultModule, "Search" | "Vault">,
    event: ChangeEvent<HTMLSelectElement>
  ) {
    const nextPageSize = Number(event.target.value);
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      setSearchPageSize(nextPageSize);
      setSearchPage(1);
      if (submittedSearchFilters) {
        void loadSearchCards(submittedSearchFilters, 1, nextPageSize, searchOrder);
      }
      return;
    }

    setVaultSelectedCardIds([]);
    setVaultPageSize(nextPageSize);
    setVaultPage(1);
  }

  function updateModuleOrder(module: Extract<VaultModule, "Search" | "Vault">, nextOrder: VaultCardOrder) {
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      setSearchOrder(nextOrder);
      setSearchPage(1);
      if (submittedSearchFilters) {
        void loadSearchCards(submittedSearchFilters, 1, searchPageSize, nextOrder);
      }
      return;
    }

    setVaultSelectedCardIds([]);
    setVaultOrder(nextOrder);
    setVaultPage(1);
  }

  function updateDeckPageSize(event: ChangeEvent<HTMLSelectElement>) {
    setDeckSelectedCardIds([]);
    setDeckPageSize(Number(event.target.value));
    setDeckPage(1);
  }

  function updateDeckOrder(event: ChangeEvent<HTMLSelectElement>) {
    setDeckSelectedCardIds([]);
    setDeckOrder(event.target.value as VaultCardOrder);
    setDeckPage(1);
  }

  function updateModulePage(module: Extract<VaultModule, "Search" | "Vault">, nextPage: number) {
    if (module === "Search") {
      setSearchSelectedCardIds([]);
      setSearchPage(nextPage);
      if (submittedSearchFilters) {
        void loadSearchCards(submittedSearchFilters, nextPage, searchPageSize, searchOrder);
      }
      return;
    }

    setVaultSelectedCardIds([]);
    setVaultPage(nextPage);
  }

  function updateDeckPage(nextPage: number) {
    setDeckSelectedCardIds([]);
    setDeckPage(nextPage);
  }

  async function loadSearchCards(
    filters: VaultCardFilters,
    page: number,
    pageSize: number,
    order: VaultCardOrder
  ) {
    // Only the latest search commits, success or failure; an older one that answers late changes nothing.
    const request = ++searchRequestRef.current;
    const isLatest = () => searchRequestRef.current === request;
    setIsSearchingSourceCards(true);
    setSourceSearchError(null);
    try {
      const response = await searchCards({
        colors: filters.manaColors,
        limit: pageSize,
        manaValues: filters.manaValues,
        offset: (page - 1) * pageSize,
        // Card Search offers only the API's orders (VAULT_CARD_ORDER_OPTIONS).
        order: order === "name_asc" ? undefined : (order as CardSearchOrder),
        query: filters.query,
        rarities: filters.rarities,
        setCodes: filters.setCodes
      });
      if (!isLatest()) {
        return;
      }
      setSearchResults({
        items: response.items.map(vaultCardFromSearchItem),
        pagination: response.pagination
      });
    } catch {
      if (!isLatest()) {
        return;
      }
      setSearchResults(null);
      setSourceSearchError("We could not search cards right now.");
    } finally {
      if (isLatest()) {
        setIsSearchingSourceCards(false);
      }
    }
  }

    const { paneShowsHomeSurface, renderPaneBody } = createVaultWorkspaceRenderers({
    activeDeck,
    activeDeckChange,
    activeDeckIdOrFallback,
    activeDeckStacks,
    activeDeckSummary,
    activeDeckTotalCardCount,
    addSourceCardsToDeck,
    addSourceCardsToVault,
    adjustSourceCardQuantity,
    allVisibleDeckCardsSelected,
    allVisibleVaultCardsSelected,
    availableModulesForPaneHome: panes.homeOptions,
    paneTabs: panes.tabs,
    vaultColumnChoice,
    clearModuleManaColors,
    clearModuleManaValues,
    clearModuleRarities,
    clearModuleSetCodes,
    closeDeckFilter,
    closeModuleFilter,
    deckCardSelectionKey,
    deckDropTargetClassName,
    deckError,
    deckExpandedSetGroups,
    deckFilters,
    deckFiltersAreActive,
    deckIsDirty,
    deckManaFilterOptions,
    deckManaValueOptions,
    deckOrder,
    deckPageSize,
    deckPagination,
    deckPaneView,
    deckRarityOptions,
    deckSearchQuery,
    deckSelectedCardIds,
    deckSelectedManaColors,
    deckSelectedManaValues,
    deckSelectedRarities,
    deckSelectedSetCodes,
    deckSelectionMode,
    deckSetFilterItems,
    deckSetFilterQuery,
    setCatalogs: { Deck: deckSetCatalog, Search: availableSets, Vault: vaultSetFilterSets },
    deckSuccess,
    decks,
    deleteDeckCardStack,
    deleteSelectedVaultCards,
    deleteVaultCard,
    discardDeckDraft: confirmDiscardDeck,
    dropSourceCardsIntoDeck,
    dropSourceCardsIntoVault,
    enterDeckDropTarget,
    enterVaultDropTarget,
    filteredDeckCardTotal,
    finishDeckCardDrag,
    finishSourceCardDrag,
    deckRename: {
      activeDeckDraft: renameDraft?.inHeader && renameDraft.deckId === activeDeckId ? renameDraft : null,
      cancel: cancelDeckRename,
      change: changeDeckRename,
      start: startDeckRename,
      submit: confirmDeckRename
    },
    handleCopyDeck: confirmCopyDeck,
    handleExportDeck: confirmExportDeck,
    handleSaveDeck: confirmSaveDeck,
    handleSaveVault: confirmSaveVault,
    isCopyingDeck,
    isDeletingDeck,
    isExportingDeck,
    isLoadingActiveDeck,
    isLoadingDecks,
    isLoadingProfileVault,
    isSavingDeck,
    isSavingProfileVault,
    isSearchingSourceCards,
    isSeasonLocked,
    isSeasonWorkspace,
    seasonId: seasonId ?? null,
    libraryDensity,
    setLibraryDensity,
    vaultCardView,
    setVaultCardView,
    deckLibraryView,
    setDeckLibraryView,
    deckCardView,
    setDeckCardView,
    deckLibraryDensity,
    setDeckLibraryDensity,
    leaveDeckDropTarget,
    leaveVaultDropTarget,
    openCreateDeckDialog,
    openDeck,
    openDeckCoverDialog,
    // The deck saved on the server, as Copy Deck and Export to Profile take it (#548).
    openDeckExport: () => {
      if (activeDeck) {
        openDeckExportFor(activeDeck);
      }
    },
    // Export on a library deck box (#674).
    openDeckExportFor,
    openDeckFilter,
    openDeleteDeckDialog,
    openDeleteSelectedDeckCardsDialog,
    // Its own window (#475); in-page when the browser blocks it or the screen is narrow.
    openImportWizard: () => {
      const outcome = openViewerWindow("import", `/window/import?opener=${PAGE_ID}`);
      if (outcome !== "window") {
        setIsImportWindowBlocked(outcome === "blocked");
        setIsImportWizardOpen(true);
      }
    },
    openPaneModule: panes.openOption,
    otherPaneDeck: panes.otherPaneDeck,
    notify: panes.notify,
    isWorkspaceVaultLoaded,
    // The saved Vault or Season Pool (#274).
    openSourceExport: () => {
      if (isSeasonWorkspace) {
        if (seasonId) {
          setExportDialog({ name: "Season Pool", target: { kind: "season-pool", seasonId } });
        }
        return;
      }
      setExportDialog({
        name: "Vault",
        note: vaultIsDirty ? "Your unsaved Vault changes are not included. Save first to include them." : "",
        target: { kind: "profile-vault" }
      });
    },
    ownedCards,
    paginatedDeckCardStacks,
    paginatedSearchCards,
    paginatedVaultCards,
    paneModule: panes.module,
    profileVaultError,
    vaultNotice,
    setVaultNotice,
    releaseSourceCardsIntoDeck,
    releaseSourceCardsIntoVault,
    reloadActiveDeck: () => reloadDeck(activeDeckIdOrFallback),
    reloadProfileVault: () => setVaultReloadKey((key) => key + 1),
    resetDeckFilters,
    resetModuleFilters,
    searchModuleCards,
    searchQuery,
    selectAllVisibleDeckCards,
    startDeckCardDrag,
    startDeckCardPointerDrag,
    startSourceCardDrag,
    startSourceCardPointerDrag,
    sourceActions,
    toggleDeckCardSelection,
    toggleDeckExpandedSetGroup,
    toggleDeckFilter,
    toggleDeckManaColor,
    toggleDeckManaValue,
    toggleDeckRarity,
    toggleDeckSetCode,
    toggleDeckSetGroup,
    toggleModuleExpandedSetGroup,
    toggleModuleFilter,
    toggleModuleManaColor,
    toggleModuleManaValue,
    toggleModuleRarity,
    toggleModuleSetCode,
    toggleModuleSetGroup,
    toggleSearchCardSelection,
    toggleVaultCardSelection,
    updateDeckOrder,
    updateDeckPage,
    updateDeckPageSize,
    updateDeckSearchQuery,
    updateModuleOrder,
    updateModulePage,
    updateModulePageSize,
    updateModuleSearchQuery,
    updateModuleSetFilterQuery,
    vaultFiltersAreActive,
    vaultIsDirty,
    vaultPaginationState,
    vaultSelectionMode,
    vaultSetFilterItems,
    searchExpandedSetGroups,
    searchOpenFilter,
    searchOrder,
    searchPageSize,
    searchPagination,
    searchSelectedCardIds,
    searchSelectedManaColors,
    searchSelectedManaValues,
    searchSelectedRarities,
    searchSelectedSetCodes,
    searchSetFilterItems,
    searchSetFilterQuery,
    searchFiltersAreActive,
    searchSelectionMode,
    allVisibleSearchCardsSelected,
    selectAllVisibleSearchCards,
    selectAllVisibleVaultCards,
    showDeckLibrary,
    setDeckSelectedCardIds,
    setDeckSuccess,
    setListError,
    setSearchSelectedCardIds,
    inspectCard: setSelectedCard,
    setVaultSelectedCardIds,
    selectedSourceCardQuantity,
    sourceSearchError,
    submittedSearchFilters,
    vaultSearchQuery,
    vaultExpandedSetGroups,
    vaultOpenFilter,
    vaultOrder,
    vaultPageSize,
    vaultSelectedCardIds,
    vaultSelectedManaColors,
    vaultSelectedManaValues,
    vaultSelectedRarities,
    vaultSelectedSetCodes,
    vaultSetFilterQuery,
    vaultDropTargetClassName,
    vaultTotalsText,
    showUnownedCards,
    setShowUnownedCards,
    hideLands,
    updateHideLands,
    unownedCardsStatus,
  });

  // The stored Season Pool row the pop-up opened on.
  const selectedPoolEntry = poolEntryOf(selectedCard);
  // The Vault card the pop-up opened on, as the draft holds it now (#577).
  const selectedVaultCard =
    !isSeasonWorkspace && selectedCard && "ownershipId" in selectedCard
      ? ownedCards.find((owned) => owned.ownershipId === selectedCard.ownershipId)
      : undefined;

  const dialogs = (
    <>
      {isCreateDeckDialogOpen ? (
        <div className="psl-vault-modal-backdrop">
          <section
            aria-labelledby="create-deck-dialog-heading"
            aria-modal="true"
            className="psl-vault-modal"
            role="dialog"
          >
            <div className="psl-vault-modal-header">
              <h2 id="create-deck-dialog-heading">Create Deck</h2>
              <button
                aria-label="Close deck creator"
                className="psl-vault-modal-close"
                onClick={closeCreateDeckDialog}
                type="button"
              >
                X
              </button>
            </div>
            <form className="psl-create-deck-form" onSubmit={createDeck}>
              <div className="field">
                <label className="label" htmlFor="new-deck-name">
                  Deck name
                </label>
                <div className="control">
                  <input
                    className="input"
                    id="new-deck-name"
                    onChange={(event) => setDeckNameDraft(event.target.value)}
                    type="text"
                    value={deckNameDraft}
                  />
                </div>
              </div>
              <div className="field">
                <label className="label" htmlFor="new-deck-size">
                  Deck size
                </label>
                {isSeasonWorkspace ? (
                  <p className="help">Season decks use the current season minimum-size rule.</p>
                ) : (
                  <div className="select psl-create-deck-size-select">
                    <select
                      id="new-deck-size"
                      onChange={(event) =>
                        setDeckSizeDraft(
                          event.target.value === "collection" ? "collection" : (Number(event.target.value) as VaultDeckSize)
                        )
                      }
                      value={deckSizeDraft}
                    >
                      {VAULT_DECK_SIZE_OPTIONS.map((deckSize) => (
                        <option key={deckSize} value={deckSize}>
                          {deckSize}
                        </option>
                      ))}
                      {/* The create dialog's own option; the import wizard's sizes stay deck sizes (#283). */}
                      <option value="collection">Collection</option>
                    </select>
                  </div>
                )}
              </div>
              {!isSeasonWorkspace && deckSizeDraft === "collection" ? (
                <CollectionSetPicker
                  onChange={setCollectionSetCodesDraft}
                  selectedSetCodes={collectionSetCodesDraft}
                  setListError={setListError}
                  sets={availableSets}
                />
              ) : null}
              <button
                className="button psl-vault-action-button"
                onClick={closeCreateDeckDialog}
                type="button"
              >
                Cancel
              </button>
              <button
                className="button psl-vault-action-button"
                disabled={
                  deckNameDraft.trim().length === 0 ||
                  (!isSeasonWorkspace && deckSizeDraft === "collection" && collectionSetCodesDraft.length === 0)
                }
                type="submit"
              >
                <Save aria-hidden="true" size={18} />
                <span>Save</span>
              </button>
            </form>
          </section>
        </div>
      ) : null}
      {renameDraft && !renameDraft.inHeader && renamingDeck ? (
        <div className="psl-vault-modal-backdrop">
          <section
            aria-labelledby="rename-deck-dialog-heading"
            aria-modal="true"
            className="psl-vault-modal"
            role="dialog"
          >
            <div className="psl-vault-modal-header">
              <h2 id="rename-deck-dialog-heading">Rename Deck</h2>
              <button
                aria-label="Close deck renamer"
                className="psl-vault-modal-close"
                onClick={cancelDeckRename}
                type="button"
              >
                X
              </button>
            </div>
            <form
              className="psl-create-deck-form"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  cancelDeckRename();
                }
              }}
              onSubmit={(event) => {
                event.preventDefault();
                confirmDeckRename();
              }}
            >
              <div className="field">
                <label className="label" htmlFor="rename-deck-name">
                  Deck name
                </label>
                <div className="control">
                  <input
                    aria-describedby={renameDraft.error ? "rename-deck-name-error" : undefined}
                    aria-invalid={renameDraft.error ? true : undefined}
                    className="input"
                    id="rename-deck-name"
                    maxLength={120}
                    onChange={(event) => changeDeckRename(event.target.value)}
                    type="text"
                    value={renameDraft.name}
                  />
                </div>
                {renameDraft.error ? (
                  <p className="help is-danger" id="rename-deck-name-error">
                    {renameDraft.error}
                  </p>
                ) : null}
              </div>
              <button
                className="button psl-vault-action-button"
                onClick={cancelDeckRename}
                type="button"
              >
                Cancel
              </button>
              <button
                className="button psl-vault-action-button"
                disabled={renameDraft.name.trim().length === 0}
                type="submit"
              >
                <Save aria-hidden="true" size={18} />
                <span>Save</span>
              </button>
            </form>
          </section>
        </div>
      ) : null}
      {selectedCard ? (
        <VaultCardInspector
          card={selectedCard}
          onClose={() => setSelectedCard(null)}
          usage={
            isSeasonWorkspace && !seasonId
              ? undefined
              : {
                  ownedCards: isWorkspaceVaultLoaded ? ownedCards : null,
                  // The Vault or Season Pool load error; a retry clears it while it runs.
                  ownedCardsError: profileVaultError,
                  seasonId: isSeasonWorkspace ? seasonId : undefined,
                  onOpenDeck: areDecksLoaded ? openDeckFromCardInspector : undefined,
                  finishChange: selectedPoolEntry
                    ? {
                        finish: selectedPoolEntry.finish,
                        finishes: selectedPoolEntry.card.finishes,
                        isPending: isChangingPoolFinish,
                        // Included basic lands are never stored (#333), so they have no copies to move.
                        movableQuantity: selectedPoolEntry.includedBasicLand ? 0 : selectedPoolEntry.quantity,
                        onChange: (toFinish, quantity) => changePoolFinish(selectedPoolEntry, toFinish, quantity)
                      }
                    : selectedVaultCard
                      ? {
                          finish: selectedVaultCard.finish,
                          finishes: selectedVaultCard.printingFinishes ?? [],
                          isPending: false,
                          // Only the player's own copies: season-held ones follow the Season Pool's finish.
                          movableQuantity: selectedVaultCard.personalQuantity,
                          onChange: (toFinish, quantity) => {
                            setOwnedCards((cards) =>
                              withMovedVaultFinish(cards, selectedVaultCard.ownershipId, toFinish, quantity)
                            );
                            // As after any added card: the moved card's row can go, so no selection points at it.
                            setVaultSelectedCardIds([]);
                          },
                          successNote: "Save Vault to keep this."
                        }
                      : undefined
                }
          }
        />
      ) : null}
      {coverDeck ? (
        <DeckCoverDialog
          deck={coverDeck}
          loadError={coverLoadError?.deckId === coverDeck.deckId ? coverLoadError.message : null}
          onChoose={confirmDeckCover}
          onClose={() => setCoverDeckId(null)}
          onRetry={() => void loadCoverDeckCards(coverDeck.deckId)}
        />
      ) : null}
      {exportDialog ? <ExportDialog {...exportDialog} onClose={() => setExportDialog(null)} /> : null}
      {/* Rendered here, outside the Vault pane, so file drops never reach the card drop targets. */}
      {isImportWizardOpen ? (
        <ImportWizardDialog
          onClose={() => setIsImportWizardOpen(false)}
          onDeckImported={addImportedDeck}
          onOpenDeck={openImportedDeck}
          onVaultImported={takeImportedVault}
          vaultIsDirty={vaultIsDirty}
          windowBlocked={isImportWindowBlocked}
        />
      ) : null}
      {/* Last, so a confirm step opens over the dialog it came from, such as Create Deck's name and size (#361). */}
      {confirmElements}
    </>
  );

  return {
    // An imported or exported profile deck joins this profile workspace's Decks.
    addProfileDeck: addImportedDeck,
    cardDragIsOut,
    // What leaving now would drop: the Vault, every deck with unsaved changes, open or not, and a typed new deck (#361).
    unsavedChanges: [
      ...(vaultIsDirty ? ["your Vault"] : []),
      ...unsavedDecks.map((deck) => deck.name),
      ...(isCreateDeckDialogOpen && (deckNameDraft.trim() !== "" || deckSizeDraft !== 40) ? ["the new deck"] : []),
      ...(renameIsUnsaved && renamingDeck ? [`the name of ${renamingDeck.name}`] : [])
    ],
    clearModuleSelection,
    dialogs,
    finishUnhandledPointerDrag,
    isSeasonWorkspace,
    // The open deck while its cards show, for the other pane's Add button (#935): the deck a drop on it goes into.
    openDeck:
      deckPaneView === "workspace" && activeDeck
        ? { name: activeDeck.name, refusal: () => deckAddButtonRefusal(activeDeck) }
        : null,
    paneShowsHomeSurface,
    pointerDragMovedTo,
    prepareModule,
    refuseCardDrop,
    renderPaneBody
  };
}


// Presentational Vault components and card helpers live in VaultCardPresentation.tsx.
