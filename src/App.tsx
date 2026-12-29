// Registers the saved-template default hook of the shared drawing core
// before any module reads tool defaults.
import { track } from "./data/analytics";
import { ALERTS_AVAILABLE } from "./data/alerts-available";
import "./window/drawings/templates";
import { createEffect, createSignal, For, lazy, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { HeaderToolbar } from "./window/header/HeaderToolbar";
import { HeaderMenu } from "./window/header/HeaderMenu";
import { buildIntervalMenu } from "./window/chart/custom-intervals";
import { HEADER_MENUS, type HeaderMenuDef } from "./window/header/header-menus/registry";
import { SymbolSearchDialog } from "./window/header/SymbolSearchDialog";
import { ChangeIntervalDialog } from "./window/chart/ChangeIntervalDialog";
import { IndicatorsDialog } from "./window/header/IndicatorsDialog";
import { ConfirmInputsHost } from "./window/chart/ConfirmInputsHost";
import { confirmInputsOf } from "./window/chart/confirm-inputs";
import { getIndicatorEntry } from "./window/chart/indicators/registry";
import { ChartPropertiesDialog } from "./window/header/ChartPropertiesDialog";
import { appearanceFrom } from "./window/header/chart-settings";
import { openCreateAlertOnSelection } from "./window/shell/create-alert";
import { ChartGrid } from "./window/chart/ChartGrid";
import { layoutFromVariantId, variantIdForLayout } from "./window/chart/layouts";
import { DrawingToolbar } from "./window/drawings/DrawingToolbar";
import { drawingPanelVisible, toggleDrawingPanel } from "./data/drawing-panel";
import { EdgeToggle } from "./components/EdgeToggle";
import { FavoritesToolbar } from "./window/drawings/FavoritesToolbar";
import { TabPanel } from "./window/shell/TabPanel";
import { TabPanelActions } from "./window/shell/TabPanelActions";
import { KeyboardShortcutsPanel } from "./window/shell/KeyboardShortcutsPanel";
import { ZoomToast } from "./window/shell/ZoomToast";
import { startPluginPrompts } from "./window/shell/plugin-prompts";
import { startPluginListSync } from "./data/plugin-watchlists";
import { WindowControls } from "./window/shell/WindowControls";
import { createMaximizedTabs, createTabPanels, railButtonCollapsed, railButtonPressed, screenerDockedAt } from "./window/shell/tab-panels";
import { AppSettingsDialog } from "./window/header/AppSettingsDialog";
import { AlertDialog } from "./window/alerts/AlertDialog";
import { startAlertEngine, onAlertFire } from "./data/alert-engine";
import { whenAlertLeader } from "./data/alert-backend";
import { startScreenAlerts } from "./data/screen-alerts";
import { AlertToasts, type AlertToastData } from "./window/alerts/AlertToast";
import { UpdateRequiredBanner } from "./window/shell/UpdateRequiredBanner";
import { NewBuildBanner } from "./window/shell/NewBuildBanner";
import { loadTabTitleParts, onTabTitlePartsChanged, saveTabTitleParts, type TabTitlePartState } from "./window/shell/tab-title";
import { reopenLabel } from "./window/shell/closed-stack";
import { initShellBus } from "./window/shell/shell-bus";
import { currentWindowLabel, initWindowStorageCleanup, isTauri, openScreenerWindow, toggleFullscreen } from "./window/shell/window-bridge";
import { RightRail } from "./window/right-rail/RightRail";
import { BottomBar } from "./window/bottom-bar/BottomBar";
import { OakScriptPanel } from "./window/oakscript/OakScriptPanel";
import { createEditorPlacements } from "./window/oakscript/editor-placements";
import { StrategyTesterPanel } from "./window/strategy-tester/StrategyTesterPanel";
import { LabSide } from "./window/script-lab/LabSide";
import { LabPanel } from "./window/script-lab/LabPanel";
import { showLabLogs } from "./window/script-lab/lab-footer";
import { intervalSeconds } from "./window/strategy-tester/equity-data";
import { PROPERTIES_INPUT, isStrategyId } from "./window/chart/indicators/strategy-entries";
import { ScreenerPanel } from "./window/screener/ScreenerPanel";
import { AssistantPanel } from "./window/assistant/AssistantPanel";
import { assistantPanel } from "./data/assistant/panel";
import { screenerPanel, type ScreenerPlacement } from "./data/screener-store";
import { SCREENER_PLACE_EVENT } from "./window/screener/ScreenerPanel";
import { SCREENER_PICK_EVENT } from "./window/screener/ScreenerWindow";
import { listen } from "@tauri-apps/api/event";
import { CHART_TYPE_IDS, chartTypeAllowed, type ChartTypeId } from "./window/chart/chart-types";
import { isEconomicSymbol, tickCount, isChartableResolution, isFullSymbol, isIntradayInterval, isIntradayResolution, symbolServesResolution, tickerOf, shownTicker, closedListingOf, toFullSymbol } from "./data/datafeed";
import { tradeJournal } from "./data/trade-journal";
import { LayoutNameDialog } from "./window/header/LayoutNameDialog";
import { DialogHost, showNotice } from "./components/Dialogs";
import { onListFull } from "./data/watchlist-limit";
import { warnListFull } from "./window/right-rail/watchlist/list-full";
import { startLocalFolderSync } from "./data/local-folders";
import { installDialogDrag } from "./components/dialog-drag";
import { installCloudSyncPrompts } from "./window/shell/cloud-sync-prompts";
import { buildFavoriteIndicatorsMenu } from "./data/indicator-favorites";
import { OAKSCRIPT_OPEN_EVENT } from "./window/chart/indicators/user-scripts";
import * as oakScripts from "./data/oakscript-store";
import { APPLY_TEMPLATE_PREFIX, buildIndicatorTemplatesMenu, SAVE_TEMPLATE_ROW_ID } from "./data/indicator-template-store";
import { buildSaveLoadMenu, layoutAutosave } from "./data/layout-store";
import { emitAppEvent, onAppEvent } from "./data/app-events";
import { setTimezone, timezone } from "./data/chart-timezone";
import { createAppTheme, createChartThemeSync } from "./window/shell/app-theme";
import { createAppTabs } from "./window/shell/app-tabs";
import { createTabLinkSync } from "./window/shell/tab-link-sync";
import { ScreenTabView } from "./window/screens/ScreenTabView";
import type { ScreenCharts } from "./window/screens/screen-charts";
import { createSavedLayouts } from "./window/shell/saved-layouts";
import { LayoutNamingDialog, SavedLayoutDialogs } from "./window/shell/SavedLayoutDialogs";
import { createUndoHistory } from "./window/shell/undo-history";
import { createChartEdits } from "./window/shell/chart-edits";
import { createChartTools } from "./window/shell/pane-changes";
import { installKeyboardShortcuts } from "./window/shell/keyboard-shortcuts";
import { installAppRequests } from "./window/shell/app-requests";
import { installLayoutSources } from "./window/shell/layout-sources";
import { ReplayToolbar } from "./window/replay/ReplayToolbar";
import { embedConfig } from "./embed/config";
import { chartLinkOf } from "./data/chart-link";
import { startDeepLinks, type OpenedLink } from "./data/deep-link";
import { requestOpenPost } from "./data/community/notifications";
import { installEmbedHost, openEmbedPopup, seedEmbedWatchlist } from "./embed/host";
import { EmbedSidePanel } from "./embed/EmbedSidePanel";
import { replayEnabled, replayToolbarShown, setReplaySessionStore, setReplayTabSource } from "./data/replay";
import { setDiagnosticsHost } from "./data/diagnostics";
import { ReplaySettingsDialog } from "./window/replay/ReplaySettingsDialog";
import { ReplayEndDialog } from "./window/replay/ReplayEndDialog";
import { OrderTicket } from "./window/trading/OrderTicket";
import { BrokerPicker } from "./window/trading/BrokerPicker";
import { TradingToasts } from "./window/trading/TradingToasts";
import { PluginToasts } from "./window/shell/PluginToasts";
import { SavedFileToast } from "./window/shell/SavedFileToast";
import { tradingUi } from "./data/trading/trading-ui";
import { replayBroker } from "./data/trading/replay-broker";
import { pluginBroker } from "./data/trading/plugin-broker";
import { startPluginRefresh } from "./data/plugin-refresh";
import { createDrawingStore } from "./window/drawings/drawing-store";
import { createChartBridge } from "./window/right-rail/community/chart-bridge";
import { setChartBridge } from "./data/community/chart-share";
import { setNotesChartHost } from "./data/symbol-notes";
import { requestShare } from "./data/community/share";
import { selectedDrawingId, selectedDrawingIds, setSelectedDrawingId, toggleSelectedDrawing } from "./window/drawings/drawing-selection";
import {
  alwaysRemoveLocked,
  armedGlyph,
  armedTool,
  cursorMode,
  hideDrawingsMode,
  hideMode,
  indicatorsHidden,
  indicatorsLocked,
  lockDrawingsMode,
  lockMode,
  magnetMode,
  magnetOn,
  magnetSnapsToIndicators,
  setArmedGlyph,
  setArmedTool,
  setCursorMode,
  setMagnetMode,
  setMagnetOn,
  setMagnetSnapsToIndicators,
  setStayMode,
  setSyncMode,
  stayMode,
  syncMode,
  toggleAlwaysRemoveLocked,
} from "./window/drawings/drawing-tools-state";
import {
  activeRailTab,
  alertDialog,
  anchorRect,
  appSettingsTab,
  closeMenu,
  onboardingOpen,
  openFirstStartOnboarding,
  setOnboardingOpen,
  setShortcutsOpen,
  shortcutsOpen,
  compareDialogOpen,
  indicatorsDialogOpen,
  indicatorsParent,
  intervalDialog,
  oakPanelOpen,
  onRailTabSelect,
  openMenu,
  openMenuAt,
  setAlertDialog,
  setAppSettingsTab,
  setCompareDialogOpen,
  setCompareTarget,
  setIndicatorsDialogOpen,
  setIndicatorsParent,
  setIntervalDialog,
  setOakPanelOpen,
  setSettingsDialogOpen,
  setSettingsDialogTab,
  setActiveRailTab,
  setSymbolDialogOpen,
  setTemplateNameDialogOpen,
  settingsDialogOpen,
  settingsDialogTab,
  symbolDialogOpen,
  symbolSearchSeed,
  templateNameDialogOpen,
} from "./window/shell/app-dialogs";

function App() {
  // A chart embedded in another website (#338): its settings, or null.
  const embed = embedConfig();
  // App theme, set before the charts are created (see app-theme.ts).
  const { theme, themeSetting, setThemeSetting, observeTheme } = createAppTheme();

  // ── Multi-tab shell ───────────────────────────────────────────────────
  // The active tab's fields back the accessor/setter pairs below, so the
  // rest of App reads `symbol()`/`interval()`/… of the focused pane (see
  // app-tabs.ts).
  const windowLabel = currentWindowLabel();
  const appTabs = createAppTabs(windowLabel);
  const {
    tabs,
    activeTabId,
    activeTab,
    tabById,
    gridTabIds,
    patchActive,
    activePaneState,
    setActivePaneIndex,
  } = appTabs;

  // Each tab keeps its panels and its watchlist (see tab-panels.ts).
  const { openScreenerTab } = createTabPanels(appTabs);

  // Reap localStorage for closed detached/new windows: non-main windows clear
  // themselves on close; the main window sweeps orphans at launch.
  let disposeStorageCleanup = () => {};
  onMount(() => {
    void initWindowStorageCleanup(windowLabel).then((d) => {
      disposeStorageCleanup = d;
    });
  });
  onCleanup(() => disposeStorageCleanup());

  onCleanup(installDialogDrag());
  installCloudSyncPrompts();
  // A watchlist change past the list size limit is refused with this warning (#358).
  onListFull(warnListFull);

  // Tab-title parts (App Settings → Tabs).
  const [tabTitleParts, setTabTitlePartsRaw] = createSignal<TabTitlePartState[]>(loadTabTitleParts());
  const setTabTitleParts = (p: TabTitlePartState[]) => { setTabTitlePartsRaw(p); saveTabTitleParts(p); };
  onCleanup(onTabTitlePartsChanged(() => setTabTitlePartsRaw(loadTabTitleParts())));

  // ── App theme and chart theme ──────────────────────────────────────────
  createChartThemeSync(theme, appTabs);

  // ── Tab syncing (colour link) ──────────────────────────────────────────
  const { broadcastLink, pushLinkSymbol, linkTab, unlinkTab, toggleLinkChannel } = createTabLinkSync(appTabs, windowLabel);

  // ── Saved chart layouts ("Manage layouts" header dropdown) ───────────────
  // The drawing store is created below (its effects run after the autosave
  // one); the layouts only call it once App is set up.
  const layouts = createSavedLayouts(appTabs, {
    drawingsFor: (key) => drawingStore.drawingsFor(key),
    setSlice: (key, next, meta) => drawingStore.setSlice(key, next, meta),
  });
  const { layoutDirty, layoutName, saveActiveLayout, requestOpenLayout } = layouts;

  // "Maximize chart", per tab (see tab-panels.ts).
  const { maximized, tabMaximized, toggleMaximize } = createMaximizedTabs(appTabs);

  // Popups of the alerts that fired (in addition to the log + sound), oldest first.
  const [alertToasts, setAlertToasts] = createSignal<AlertToastData[]>([]);

  // Active indicators on the chart — an ordered list of library registry ids
  // (see window/chart/indicators/registry.ts). Per-PANE (each chart cell
  // carries its own studies).
  const indicators = () => activePaneState().indicators;

  // ── Undo / redo, drawings, chart edits ─────────────────────────────────
  // Undo entries are applied by the chart edits (created below; only called
  // once App is set up).
  // Each tab has its own Bar Replay; the toolbar shows the shown tab's.
  setReplayTabSource(activeTabId);
  // A Bar Replay left with "Save this replay" is kept on its tab (the layout).
  setReplaySessionStore({
    load: (tabId) => tabById().get(tabId)?.replaySession ?? null,
    save: (tabId, s) => {
      if (tabById().has(tabId)) appTabs.patchTab(tabId, { replaySession: s ?? undefined });
    },
    restoreCharts: (s) => {
      const tab = appTabs.activeTab();
      const panes = tab.panes.map((p) => {
        const c = s.charts.find((x) => x.uid === p.id);
        return c ? { ...p, symbol: c.symbol, interval: c.interval, session: c.session as typeof p.session } : p;
      });
      const first = tab.panes.findIndex((p) => p.id === s.charts[0]?.uid);
      appTabs.patchTab(tab.id, { panes, ...(first >= 0 ? { activePane: first } : {}) });
    },
  });
  const undo = createUndoHistory((e, side) => chartEdits.applyUndoEntry(e, side));
  // Replay trading settings changes are undo steps.
  replayBroker.setSettingsUndo((paneId, before, after, label) => undo.commit({ kind: "replay-settings", paneId, before, after, label, at: Date.now() }));
  appTabs.migrateBareSymbols();
  appTabs.followCloseOnlyTypes();
  const drawingStore = createDrawingStore(appTabs, undo);
  const {
    drawings,
    updateDrawing,
    removeDrawing,
    cloneDrawing,
    toggleHide,
    toggleLock,
    removeAllDrawings,
    moveDrawingToDisplayIndex,
  } = drawingStore;
  const chartEdits = createChartEdits(appTabs, undo, drawingStore);
  // The chart in focus as the window reads it, and what a change of it does (see pane-changes.ts).
  const chart = createChartTools({ tabs: appTabs, undo, edits: chartEdits, broadcastLink });
  const { symbol, interval, chartType, session, layout, setSymbol, setInterval, setChartType, setSession, setLayout, onSymbolPicked } = chart;
  // The OakScript editor in a tab or in a window of its own (#325).
  const editorPlacements = createEditorPlacements({ tabs: appTabs, edits: chartEdits, editorOpen: oakPanelOpen, setEditorOpen: setOakPanelOpen });
  // Settings > About > Copy diagnostic info and the get_diagnostics agent tool read the tabs and drawings.
  setDiagnosticsHost({ tabs: appTabs, drawings: drawingStore });
  const {
    patchStudyInputs,
    addIndicator,
    toggleScriptOnChart,
    removeAllIndicators,
    saveIndicatorTemplateNamed,
    applyIndicatorTemplate,
    changeLayoutSizes,
    addCompare,
    addCompareFromList,
    removeCompare,
    compareAdded,
    compareRecent,
  } = chartEdits;
  function removeAllObjects() {
    removeAllDrawings();
    removeAllIndicators();
  }

  // App onboarding (loaded when shown): once on the desktop app's first start,
  // in the main window; then from the main menu.
  const AppOnboarding = lazy(() => import("./window/shell/AppOnboarding").then((m) => ({ default: m.AppOnboarding })));
  onMount(() => { if (isTauri() && windowLabel === "main") openFirstStartOnboarding(); });

  // The data plugins changed: each window reads again what depends on them (see data/plugin-refresh.ts).
  onMount(() => {
    if (isTauri()) onCleanup(startPluginRefresh());
  });

  // Plugins' questions to the user (a broker login's code): asked in the main window.
  onMount(() => {
    if (isTauri() && windowLabel === "main") onCleanup(startPluginPrompts());
  });
  // Data plugins' watchlists (#381): the main window keeps the opened ones up to date.
  onMount(() => {
    if (isTauri() && windowLabel === "main") onCleanup(startPluginListSync());
  });

  // Synced folders of CSV files (#267): the main window keeps them in sync.
  onMount(() => {
    if (isTauri() && windowLabel === "main") onCleanup(startLocalFolderSync((text) => showNotice({ title: "Local data", text })));
  });

  // Main series / compared symbol menu "Symbol info…" (loaded on first use).
  const SymbolInfoDialog = lazy(() => import("./window/chart/SymbolInfoDialog").then((m) => ({ default: m.SymbolInfoDialog })));
  const [symbolInfoFor, setSymbolInfoFor] = createSignal<string | null>(null);
  onCleanup(onAppEvent("chart-open-symbol-info", (d) => { if (d?.symbol) setSymbolInfoFor(d.symbol); }));

  // Legend "Source code": the script becomes the editor's current one and the
  // panel opens (an open panel switches to it itself).
  onCleanup(
    onAppEvent(OAKSCRIPT_OPEN_EVENT, (d) => {
      const id = d?.scriptId;
      if (!id) return;
      oakScripts.setCurrentScriptId(id);
      if (!oakPanelOpen()) setOakPanelOpen(true);
    }),
  );

  // Trade journal: a trade goes to every chart of the tab.
  tradeJournal.setNavigator(chart.showTrade);
  onCleanup(() => tradeJournal.setNavigator(null));

  /** A link the app opens: a Community post (its panel) or a chart (a new tab). */
  const openLink = (link: OpenedLink) => {
    if ("chart" in link) return chart.showChartLink(link.chart, true);
    setActiveRailTab("community");
    requestOpenPost(link.post, { openChart: true });
  };
  if (!embed && !isTauri()) {
    const link = chartLinkOf(location.search);
    if (link) chart.showChartLink(link, false);
  }
  onMount(() => {
    if (embed || !isTauri()) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void startDeepLinks(openLink).then(
      (s) => (gone ? s() : (stop = s)),
      (e) => console.warn("[deep-link] links not taken", e),
    );
    onCleanup(() => {
      gone = true;
      stop?.();
    });
  });

  // Symbol notes (#301): a note keeps the shown charts; a click on it puts them back.
  setNotesChartHost(chart.noteCharts);
  onCleanup(() => setNotesChartHost(null));

  // The order ticket's default symbol; it closes with Bar Replay.
  createEffect(() => tradingUi.setActiveSymbol(symbol()));
  // A tab switch only hides it: the tab left keeps its replay.
  createEffect(
    on([activeTabId, replayEnabled], ([tab, on], prev) => {
      // A connected broker plugin keeps it.
      if (!on && (!prev || prev[0] === tab) && !pluginBroker.status()?.active) tradingUi.closeTicket();
    }),
  );

  // The screener in its own window: opening it (the rail button) opens or raises the window; its row picks change
  // this window's chart (the main window only).
  createEffect(() => {
    if (screenerPanel.open() && screenerPanel.placement() === "window") {
      openScreenerWindow();
      screenerPanel.setOpen(false);
    }
  });
  if (windowLabel === "main" && isTauri()) {
    const off = listen<{ ticker: string }>(SCREENER_PICK_EVENT, (e) => onSymbolPicked(e.payload.ticker));
    const offPlace = listen<{ placement: ScreenerPlacement }>(SCREENER_PLACE_EVENT, (e) => {
      screenerPanel.setPlacement(e.payload.placement);
      screenerPanel.setOpen(true);
    });
    onCleanup(() => {
      void off.then((f) => f());
      void offPlace.then((f) => f());
    });
  }

  onMount(() => onCleanup(initShellBus({ stripIndexAt: appTabs.stripIndexAt, insertTab: appTabs.insertTab })));

  // Settings > Coding agents: the agent tool calls the endpoint hands this window (src/agent/), and the AI assistant
  // panel's.
  onMount(() => {
    if (!isTauri()) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void Promise.all([import("./agent/bridge"), import("./data/assistant/session")]).then(([{ createAgentServer, installAgentBridge }, { setAssistantHost }]) => {
      if (gone) return;
      const server = createAgentServer({
        tabs: appTabs,
        edits: chartEdits,
        drawings: drawingStore,
        setSymbol: chart.openSymbol,
        setInterval,
        layouts,
      });
      // The AI assistant panel runs the same tools in this window.
      setAssistantHost(server);
      stop = installAgentBridge(server);
    });
    onCleanup(() => {
      gone = true;
      stop?.();
    });
  });

  // Community: the active chart attached to a post, a shared chart opened on it (#206).
  onMount(() => {
    setChartBridge(
      createChartBridge({
        tabs: appTabs,
        drawings: drawingStore,
        setSymbol: chart.openSymbol,
        setInterval,
      }),
    );
    onCleanup(() => setChartBridge(null));
  });

  // ── Header dropdowns ───────────────────────────────────────────────────
  /** Snapshot menu rows (the link and tweet rows are cloud actions, not offered). "Open in new tab" opens the PNG
   *  in the OS default viewer (temp file via the open_snapshot command). */
  const snapshotRows: Record<string, () => void> = {
    "save-chart-image": () => emitAppEvent("chart-snapshot", { action: "download" }),
    "copy-chart-image": () => emitAppEvent("chart-snapshot", { action: "copy" }),
    "open-image-in-new-tab": () => emitAppEvent("chart-snapshot", { action: "open" }),
    "share-to-community": () => requestShare({ attach: true }),
    "snapshot-to-community": () => requestShare({ snapshotOnly: true }),
  };

  /** Each header dropdown in one place: its rows when they come from live state (otherwise the registry entry), the
   *  row shown as the current choice, and what picking a row does. A menu missing here only shows its rows. */
  const headerMenus: Record<string, { build?: () => HeaderMenuDef; selected?: () => string | undefined; onSelect?: (rowId: string) => void }> = {
    "chart-interval": { build: buildIntervalMenu, selected: interval, onSelect: setInterval },
    candles: {
      selected: chartType,
      onSelect: (rowId) => {
        if (CHART_TYPE_IDS.has(rowId as ChartTypeId)) setChartType(rowId as ChartTypeId);
      },
    },
    "layout-setup": { selected: () => variantIdForLayout(layout()), onSelect: (rowId) => setLayout(layoutFromVariantId(rowId)) },
    "save-load-menu": {
      // Built from the live autosave state and the saved-layouts list.
      build: () =>
        buildSaveLoadMenu({
          activeId: activeTab().savedLayoutId,
          autosave: layoutAutosave(),
          dirty: layoutDirty(),
          summaryOf: layouts.summaryOfLayout,
        }),
      onSelect: (rowId) => layouts.onManageLayoutsSelect(rowId),
    },
    "take-a-snapshot": {
      // An embedded chart has no community to share to.
      build: embed
        ? () => {
            const def = HEADER_MENUS["take-a-snapshot"];
            return { ...def, sections: def.sections.map((s) => ({ ...s, items: s.items.filter((i) => !i.id.includes("community")) })).filter((s) => s.items.length) };
          }
        : undefined,
      onSelect: (rowId) => snapshotRows[rowId]?.(),
    },
    // A favourite row adds that study to the focused pane (one more instance when it is already on the chart).
    "show-favorite-indicators": { build: buildFavoriteIndicatorsMenu, onSelect: (rowId) => addIndicator(rowId) },
    "indicator-templates": {
      build: buildIndicatorTemplatesMenu,
      onSelect: (rowId) => {
        if (rowId === SAVE_TEMPLATE_ROW_ID) setTemplateNameDialogOpen(true);
        else if (rowId.startsWith(APPLY_TEMPLATE_PREFIX)) applyIndicatorTemplate(rowId.slice(APPLY_TEMPLATE_PREFIX.length));
      },
    },
  };

  function onMenuSelect(rowId: string) {
    const id = openMenu();
    if (id) headerMenus[id]?.onSelect?.(rowId);
  }

  /** Rows of the open dropdown. */
  function currentMenuDef(): HeaderMenuDef | undefined {
    const id = openMenu();
    if (!id) return undefined;
    return headerMenus[id]?.build?.() ?? HEADER_MENUS[id];
  }

  function selectedRowForOpenMenu(): string | undefined {
    const id = openMenu();
    return id ? headerMenus[id]?.selected?.() : undefined;
  }

  onMount(() => {
    observeTheme();

    onCleanup(
      installKeyboardShortcuts({
        tabs: appTabs,
        symbol,
        interval,
        session,
        setSession,
        undo: undo.undo,
        redo: undo.redo,
        saveLayout: () => saveActiveLayout(),
        openLayoutBrowser: () => layouts.setLayoutBrowserOpen(true),
      }),
    );

    onCleanup(
      installAppRequests({
        tabs: appTabs,
        activeSettingsDraft: chart.activeSettingsDraft,
        commitChartSettings: chart.commitChartSettings,
        removeAllIndicators,
        setSession,
      }),
    );
    // Chart menus: sources added / applied to the entire layout, pasted
    // sources, "Move chart".
    onCleanup(installLayoutSources(appTabs, undo, drawingStore));

    // Start the alert engine and surface fires as a transient toast. ONE
    // engine per app, not per window: detached chart windows load this same
    // bundle, and a second engine would duplicate every fire (sound, toast,
    // OS notification, webhook POST) and race the shared kv fire log. The
    // backend names the window that runs it (another one takes over when it
    // is closed). The other windows still read the store for their alert UI.
    // An embedded chart keeps no alerts (#338), nor does the web version.
    if (!embed && ALERTS_AVAILABLE)
      whenAlertLeader(windowLabel, () => {
        startAlertEngine(windowLabel);
        startScreenAlerts();
      });
    if (embed) {
      seedEmbedWatchlist(embed);
      onCleanup(
        installEmbedHost(embed, {
          symbol,
          interval,
          charts: () => activeTab().panes.map((p) => ({ symbol: p.symbol, interval: p.interval })),
          setSymbol,
          setChartSymbols: (list) => patchActive({ panes: activeTab().panes.map((p, i) => (list[i] && list[i] !== p.symbol ? { ...p, symbol: list[i] } : p)) }),
          setInterval,
          setChartType,
          setTheme: setThemeSetting,
        }),
      );
    }
    let toastSeq = 0;
    const offFire = onAlertFire((f) => {
      setAlertToasts((list) => [...list, { id: `${f.time}-${++toastSeq}`, alertId: f.alertId, symbol: f.symbol, message: f.message, time: f.time, sound: f.sound }]);
    });
    onCleanup(offFire);
  });

  /** The drawing panel, the chart tabs' and the screens' charts' (`hotkeys`: the one instance that takes them). */
  const AppDrawingToolbar = (p: { collapsed: boolean; hotkeys?: boolean }) => (
    <DrawingToolbar
      collapsed={p.collapsed}
      hotkeys={p.hotkeys !== false}
      armedTool={armedTool()}
      setArmedTool={setArmedTool}
      setArmedGlyph={setArmedGlyph}
      cursorMode={cursorMode()}
      setCursorMode={setCursorMode}
      magnet={magnetOn()}
      setMagnet={setMagnetOn}
      magnetMode={magnetMode()}
      setMagnetMode={setMagnetMode}
      magnetSnapsToIndicators={magnetSnapsToIndicators()}
      setMagnetSnapsToIndicators={setMagnetSnapsToIndicators}
      stayMode={stayMode()}
      setStayMode={setStayMode}
      hideMode={hideMode()}
      hidden={{ drawings: hideDrawingsMode(), indicators: indicatorsHidden() }}
      onToggleHide={toggleHide}
      lockMode={lockMode()}
      locked={{ drawings: lockDrawingsMode(), indicators: indicatorsLocked() }}
      onToggleLock={toggleLock}
      onRemoveAll={removeAllDrawings}
      onRemoveIndicators={removeAllIndicators}
      onRemoveAllObjects={removeAllObjects}
      alwaysRemoveLocked={alwaysRemoveLocked()}
      onToggleAlwaysRemoveLocked={toggleAlwaysRemoveLocked}
      drawingCount={drawings().length}
      indicatorCount={indicators().length}
      syncMode={syncMode()}
      setSyncMode={setSyncMode}
    />
  );

  // The charts of a screen tab (the Scalping Desk's chart windows) are the tab's panes, with the chart tabs' tools.
  const screenCharts: ScreenCharts = {
    tools: {
      get theme() { return theme(); },
      get timeZone() { return timezone().iana; },
      get timeZoneLabel() { return timezone().label; },
      chartEdits,
      drawingStore,
      get indicatorsHidden() { return indicatorsHidden(); },
      get indicatorsLocked() { return indicatorsLocked(); },
      get armedTool() { return armedTool(); },
      get cursorMode() { return cursorMode(); },
      get armedGlyph() { return armedGlyph(); },
      get magnet() { return magnetOn(); },
      get magnetMode() { return magnetMode(); },
      get magnetSnapsToIndicators() { return magnetSnapsToIndicators(); },
      get stayMode() { return stayMode(); },
      onDisarm: () => setArmedTool(null),
      get selectedDrawingId() { return selectedDrawingId(); },
      get selectedDrawingIds() { return selectedDrawingIds(); },
      setSelectedDrawingId,
      toggleSelectedDrawing,
      onChangeSymbol: chart.changeSymbol,
      onChangeInterval: chart.changeInterval,
      onSetInterval: setInterval,
      onChangeCompareSymbol: chart.changeCompareSymbol,
    },
    Toolbar: (p) => {
      // The layout picker is the window's own: its templates are those of a chart tab, for the window's charts.
      const [layoutMenu, setLayoutMenu] = createSignal<DOMRect | null>(null);
      return (
        <>
          <HeaderToolbar
            embed={{ symbolSearch: false, snapshot: false, compare: false, layout: true }}
            interval={p.pane.interval}
            chartType={p.pane.chartType}
            layout={p.layout}
            onChartTypeChange={setChartType}
            chartTypeAvailable={(id) => chartTypeAllowed(id, isEconomicSymbol(p.pane.symbol), tickCount(p.pane.interval))}
            onIntervalChange={setInterval}
            intervalAvailable={(id) => symbolServesResolution(p.pane.symbol, id)}
            onMenuOpen={(id, anchor) => (id === "layout-setup" ? setLayoutMenu((open) => (open ? null : anchor)) : openMenuAt(id, anchor))}
            onOpenIndicators={chart.openIndicators}
          />
          <Show when={layoutMenu()}>
            {(anchor) => (
              <HeaderMenu
                menu={HEADER_MENUS["layout-setup"]}
                menuId="layout-setup"
                anchor={anchor()}
                selectedRowId={variantIdForLayout(p.layout)}
                layoutSync={false}
                onSelect={(rowId) => p.onLayout(layoutFromVariantId(rowId))}
                onClose={() => setLayoutMenu(null)}
              />
            )}
          </Show>
        </>
      );
    },
    DrawingBar: (p) => <AppDrawingToolbar collapsed={p.collapsed} hotkeys={false} />,
    update: (tabId, patch) => appTabs.patchTab(tabId, patch),
  };

  return (
    <div class="flex h-full w-full flex-col">
      <Show when={!embed}>
      <div class="tab-bar" data-tauri-drag-region>
        <TabPanel
          tabs={tabs()}
          activeId={activeTabId()}
          onActivate={appTabs.activateTab}
          onClose={appTabs.closeTab}
          onNewTab={appTabs.newTab}
          onNewLabTab={appTabs.newLabTab}
          onNewScreenTab={appTabs.newScreenTab}
          onReorder={appTabs.reorderTab}
          onDuplicate={appTabs.duplicateTab}
          onCloseOthers={appTabs.closeOthers}
          onCloseToRight={appTabs.closeToRight}
          onCopySymbol={appTabs.copyTabSymbol}
          onCopyLink={appTabs.copyTabLink}
          onDetach={appTabs.detachTab}
          onDropOnWindow={appTabs.dropTabOnWindow}
          onReload={appTabs.reloadTab}
          onTogglePin={appTabs.togglePinTab}
          onDevTools={appTabs.openDevTools}
          canDetach={isTauri()}
          onCustomizeTitle={() => setAppSettingsTab("tabs")}
          titleParts={tabTitleParts()}
          onLink={linkTab}
          onUnlink={unlinkTab}
          onToggleChannel={toggleLinkChannel}
        />
        <TabPanelActions
          onOpenAppSettings={() => setAppSettingsTab("general")}
          onNewTab={appTabs.newTab}
          reopenLabel={reopenLabel()}
          onReopen={() => void appTabs.reopenClosed()}
          themeSetting={themeSetting()}
          onThemeChange={setThemeSetting}
          onOpenLink={openLink}
        />
        <WindowControls />
      </div>
      </Show>
      {/* Main layout (header toolbar + chart area) | screener split view.
          The split view takes its width from the right; in its fullscreen
          mode the main layout is hidden (kept mounted). The panels keep their
          places right to left (ot-panel-row, styles/rtl.css). */}
      {/* An editor tab (#325) shows the editor in place of the layout below (kept mounted). */}
      <editorPlacements.EditorTabView theme={theme()} />
      {/* A screen tab (Scalping Desk, Themes, Stock Screener) shows its view in place of the layout below too. */}
      <ScreenTabView
        tab={activeTab()}
        theme={theme()}
        onChange={(screen) => appTabs.patchScreen(activeTabId(), screen)}
        onLinkSymbol={pushLinkSymbol}
        onOpenChart={chart.openSymbolInChartTab}
        charts={screenCharts}
      />
      <div
        class="ot-panel-row flex flex-1 flex-row"
        style={{ "min-height": 0, "min-width": 0, position: "relative", display: activeTab().editor || activeTab().screen ? "none" : undefined }}
      >
      <div
        class="flex flex-1 flex-col"
        style={{
          "min-height": 0,
          "min-width": 0,
          overflow: "hidden",
          display: screenerDockedAt("right") && screenerPanel.fullscreen() ? "none" : undefined,
        }}
      >
      <Show when={!embed?.hideTopToolbar}>
      <HeaderToolbar
        embed={
          embed
            ? {
                symbolSearch: embed.allowSymbolChange,
                snapshot: !embed.hideSnapshotButton,
                onPopup: embed.popupButton ? () => openEmbedPopup(embed, symbol(), interval()) : undefined,
              }
            : undefined
        }
        symbol={shownTicker(symbol())}
        closedSymbol={closedListingOf(symbol())?.last}
        interval={interval()}
        chartType={chartType()}
        onChartTypeChange={setChartType}
        chartTypeAvailable={chart.chartTypeAvailable}
        layout={layout()}
        onIntervalChange={setInterval}
        intervalAvailable={chart.intervalAvailable}
        onMenuOpen={openMenuAt}
        onSymbolSearch={chart.changeSymbol}
        onOpenIndicators={chart.openIndicators}
        onToggleFullscreen={() => void toggleFullscreen()}
        onOpenSettings={() => setSettingsDialogOpen(true)}
        onOpenAppSettings={(tab) => setAppSettingsTab(tab)}
        onCreateAlert={() => openCreateAlertOnSelection(symbol())}
        layoutName={layoutName()}
        layoutDirty={layoutDirty()}
        onSaveLayout={() => {
          track("layout_saved");
          saveActiveLayout();
        }}
        onApplyIndicatorTemplate={applyIndicatorTemplate}
        activeLayoutId={activeTab().savedLayoutId}
        onOpenLayout={requestOpenLayout}
        onUndo={undo.undo}
        onRedo={undo.redo}
        canUndo={undo.canUndo()}
        canRedo={undo.canRedo()}
        undoLabel={undo.undoLabel()}
        redoLabel={undo.redoLabel()}
        onCompare={() => setCompareDialogOpen(true)}
      />
      </Show>
      {/* chart-area — flex row: drawing toolbar | chart-pane | right rail.
          Mirrors the mock's `.chart-area` (App.tsx) so the right rail spans
          the full height and the bottom bar lives inside the chart-pane. */}
      <div
        class="ot-panel-row flex flex-1 flex-row"
        style={{
          "min-height": 0,
          "min-width": 0,
          "background-color": "var(--ot-chart-bg)",
          position: "relative",
          // 4px separator under the header toolbar — the whole body row
          // (drawing toolbar + chart + rail) sits 4px below the header, the gap
          // revealing the #2e2e2e window background. Mirrors mock `.chart-area`.
          "border-top": "4px solid var(--ot-line-faint)",
        }}
      >
        {/* The drawing toolbar, and the tab on its edge that hides and shows it (also the main menu's Drawings panel). */}
        <div class="drawing-toolbar-side">
        <AppDrawingToolbar collapsed={!drawingPanelVisible()} />
        <EdgeToggle side="left" open={drawingPanelVisible()} onToggle={toggleDrawingPanel} name="drawing-toolbar-toggle" />
        </div>
        {/* chart-pane — flex column: chart canvas stacked over the bottom bar
            (mock's `.chart-pane` > `.chart-pane-canvas` + <BottomBar>). */}
        <div
          class="flex flex-1 flex-col"
          style={{
            "min-width": 0,
            position: "relative",
            // 4px gutters framing the chart on the left (drawing toolbar) and
            // right (watchlist rail) — same #2e2e2e seam as the top. Bottom is
            // the window edge (no gutter). Mirrors mock `.chart-pane`.
            "border-inline": "4px solid var(--ot-line-faint)",
            // Painted so the 2px seam above the bottom bar (its margin-top)
            // and the rounded chart-card corners show the window background.
            "background-color": "var(--ot-line-faint)",
          }}
        >
          {/* A Script Lab tab (#444): the editor at the start of its chart, the Lab panel at its end. */}
          <div class="lab-row ot-panel-row">
          <Show when={activeTab().lab}>
            <LabSide side="left" name="lab-editor" storageKey="ot:lab:editorWidth" defaultWidth={560} minWidth={320} class="lab-editor">
              <OakScriptPanel
                theme={theme()}
                placement="lab"
                indicators={indicators()}
                onToggleIndicator={toggleScriptOnChart}
                onAddIndicator={addIndicator}
                onClose={() => {}}
                onLogs={(scriptId) => showLabLogs(scriptId)}
              />
            </LabSide>
          </Show>
          <div
            class="lab-chart flex-1"
            style={{
              "background-color": "var(--ot-chart-bg)",
              "min-height": 0,
              // A Lab tab's sides give way before the chart gets this narrow.
              "min-width": activeTab().lab ? "240px" : 0,
              position: "relative",
            }}
          >
            <FavoritesToolbar />
            <For each={gridTabIds()}>
              {(tabId) => (
            <Show when={tabById().get(tabId)}>
              {(shownTab) => {
                // Closing a tab ends this <Show> in the same update as its chart's last reads, and the accessor
                // then throws "Stale read from <Show>" (app error reports, closing tabs): those reads take the tab
                // as it last was.
                let last = untrack(shownTab);
                const tab = () => {
                  const t = tabById().get(tabId);
                  if (t) last = t;
                  return last;
                };
                return (
            <ChartGrid
              shown={tabId === activeTabId()}
              tabId={tabId}
              lab={tab().lab}
              layout={tab().layout}
              panes={tab().panes}
              activePane={tab().activePane}
              setActivePane={setActivePaneIndex}
              onCompareSymbols={addCompareFromList}
              maximized={tabMaximized(tabId)}
              onToggleMaximize={toggleMaximize}
              sizes={tab().layoutSizes?.[tab().layout]}
              onSizes={(sizes) => changeLayoutSizes(tabId, sizes)}
              theme={theme()}
              timeZone={timezone().iana}
              timeZoneLabel={timezone().label}
              chartEdits={chartEdits}
              drawingStore={drawingStore}
              onChangeCompareSymbol={(i, id) => chart.changeCompareSymbol(tabId, i, id)}
              linkSyncVisible={tab().panes.length > 1 && (tab().sync.symbol || tab().sync.interval)}
              onChangeInterval={chart.changeInterval}
              onSetInterval={setInterval}
              onChangeSymbol={chart.changeSymbol}
              indicatorsHidden={indicatorsHidden()}
              indicatorsLocked={indicatorsLocked()}
              armedTool={armedTool()}
              cursorMode={cursorMode()}
              armedGlyph={armedGlyph()}
              magnet={magnetOn()}
              magnetMode={magnetMode()}
              magnetSnapsToIndicators={magnetSnapsToIndicators()}
              stayMode={stayMode()}
              onDisarm={() => setArmedTool(null)}
              selectedDrawingId={selectedDrawingId()}
              selectedDrawingIds={selectedDrawingIds()}
              setSelectedDrawingId={setSelectedDrawingId}
              toggleSelectedDrawing={toggleSelectedDrawing}
            />
                );
              }}
            </Show>
              )}
            </For>
          </div>
          <Show when={activeTab().lab}>
            {(lab) => (
              <LabSide side="right" name="lab-panel" storageKey="ot:lab:panelWidth" defaultWidth={300} minWidth={220}>
                <LabPanel
                  chartId={activePaneState().id}
                  range={lab().range}
                  onRange={(range) => {
                    // A split outside the new range goes.
                    const at = lab().split;
                    const split = range && at !== undefined && at > range.from && at <= range.to ? at : undefined;
                    appTabs.patchTab(activeTab().id, { lab: { ...lab(), range, split } });
                  }}
                  split={lab().range ? lab().split : undefined}
                  onSplit={(split) => appTabs.patchTab(activeTab().id, { lab: { ...lab(), split } })}
                  intraday={isIntradayInterval(interval())}
                  timeZone={chart.timeZone()}
                />
              </LabSide>
            )}
          </Show>
          </div>
          {/* A Script Lab tab has its editor beside the chart. */}
          <Show when={oakPanelOpen() && !activeTab().lab}>
            <OakScriptPanel
              theme={theme()}
              indicators={indicators()}
              onToggleIndicator={toggleScriptOnChart}
              onAddIndicator={addIndicator}
              onClose={() => setOakPanelOpen(false)}
              onOpenEditor={(where) => where !== "in-place" && editorPlacements.openOut(where)}
            />
          </Show>
          {/* The screener placed in the bottom panel (its title menu, Placement). */}
          <Show when={screenerDockedAt("bottom")}>
            <ScreenerPanel windowLabel={windowLabel} onSymbolPicked={onSymbolPicked} dock="bottom" onOpenInTab={openScreenerTab} />
          </Show>
          {/* Bar Replay toolbar, above the bottom bar while replay is on. */}
          <Show when={replayToolbarShown()}>
            <ReplayToolbar />
          </Show>
          <Show when={!embed || embed.dateRanges}>
          <BottomBar
            interval={interval()}
            setInterval={setInterval}
            session={session()}
            onSessionChange={setSession}
            timezoneLabel={timezone().label}
            timezoneIana={chart.timeZone()}
            onTimezoneChange={(e) => setTimezone({ label: e.label, iana: e.iana })}
            maximized={maximized()}
            onToggleMaximize={toggleMaximize}
          />
          </Show>
          {/* Strategy Tester: the reference app's footer report, shown while the
              active chart holds a strategy. */}
          <StrategyTesterPanel
            lab={!!activeTab().lab}
            labChart={activeTab().lab ? activePaneState().id : undefined}
            onApplyInputs={(id, inputs) => {
              // The run's inputs exactly: the ones it did not set go back to their defaults.
              const tab = activeTab();
              const cur = activePaneState().indicatorSettings?.[id]?.inputs ?? {};
              patchStudyInputs(tab.id, tab.activePane, id, { ...Object.fromEntries(Object.keys(cur).map((k) => [k, undefined])), ...inputs });
            }}
            replayTab={replayToolbarShown()}
            strategyIds={indicators().filter(isStrategyId)}
            intraday={isIntradayInterval(interval())}
            intervalSec={intervalSeconds(interval())}
            interval={interval()}
            chartStyle={activePaneState().chartType}
            symbol={symbol()}
            properties={(id) => ((activePaneState().indicatorSettings?.[id]?.inputs as Record<string, unknown> | undefined)?.[PROPERTIES_INPUT] ?? {}) as Record<string, unknown>}
            onPatchProperties={(id, patch) => {
              const cur = ((activePaneState().indicatorSettings?.[id]?.inputs as Record<string, unknown> | undefined)?.[PROPERTIES_INPUT] ?? {}) as Record<string, unknown>;
              const tab = activeTab();
              patchStudyInputs(tab.id, tab.activePane, id, { [PROPERTIES_INPUT]: { ...cur, ...patch } });
            }}
            onSettings={(id, tab) => emitAppEvent("chart-open-study-settings", { id, tab })}
            onAddStrategy={() => emitAppEvent("chart-open-indicators")}
            onShowOnChart={(time) => emitAppEvent("chart-link-time", { time })}
            onSymbol={setSymbol}
            timeZone={{ label: timezone().label, iana: chart.timeZone() }}
          />
        </div>
        {/* activeSymbol is the pane's symbol as it is, full name or bare ticker: the watchlist and its details
            accept both. */}
        {/* Order ticket (paper trading in Bar Replay, or a connected broker plugin), docked left of the right rail. */}
        <Show when={replayEnabled() || !!pluginBroker.status()?.active}>
          <OrderTicket />
        </Show>
        <Show
          when={!embed}
          fallback={
            <Show when={embed && (embed.watchlist.length > 0 || embed.movers || embed.details)}>
              <EmbedSidePanel
                watchlist={!!embed?.watchlist.length}
                movers={!!embed?.movers}
                details={!!embed?.details}
                activeSymbol={symbol()}
                interval={interval()}
                onSymbolSelect={onSymbolPicked}
                onAddCompare={addCompareFromList}
              />
            </Show>
          }
        >
        <RightRail
          activeTab={activeRailTab()}
          setActiveTab={onRailTabSelect}
          activeSymbol={symbol()}
          activeTicker={symbol()}
          onSymbolSelect={onSymbolPicked}
          onAddCompare={addCompareFromList}
          interval={interval()}
          timeZone={chart.timeZone()}
          onIntervalSelect={setInterval}
          drawings={drawings()}
          selectedDrawingId={selectedDrawingId()}
          setSelectedDrawingId={setSelectedDrawingId}
          updateDrawing={updateDrawing}
          removeDrawing={removeDrawing}
          moveDrawing={moveDrawingToDisplayIndex}
          cloneDrawing={cloneDrawing}
          pressedTab={railButtonPressed}
          collapsedTab={railButtonCollapsed}
          onOpenAlertSettings={() => setAppSettingsTab("alerts")}
        />
        </Show>
      </div>
      </div>
      <Show when={screenerDockedAt("right")}>
        <ScreenerPanel windowLabel={windowLabel} onSymbolPicked={onSymbolPicked} onOpenInTab={openScreenerTab} />
      </Show>
      {/* AI assistant (desktop: its requests go through Rust). */}
      <Show when={assistantPanel.open() && isTauri()}>
        <AssistantPanel ticker={tickerOf(symbol())} />
      </Show>
      </div>
      <Show when={openMenu() && currentMenuDef() && anchorRect()}>
        <HeaderMenu
          menu={currentMenuDef()!}
          menuId={openMenu()!}
          anchor={anchorRect()!}
          selectedRowId={selectedRowForOpenMenu()}
          intervalAvailable={chart.intervalAvailable}
          chartTypeAvailable={(id) => chart.chartTypeAvailable(id as ChartTypeId)}
          onSelect={onMenuSelect}
          onClose={closeMenu}
        />
      </Show>
      <LayoutNamingDialog layouts={layouts} />
      <Show when={templateNameDialogOpen()}>
        <LayoutNameDialog
          title="Save indicator template"
          submitLabel="Save"
          fieldLabel="Template name"
          onSubmit={saveIndicatorTemplateNamed}
          onClose={() => setTemplateNameDialogOpen(false)}
        />
      </Show>
      <DialogHost />
      <ReplaySettingsDialog />
      <ReplayEndDialog />
      {/* Here, not under the Trade button: leaving replay for a broker hides the button when no plugin is enabled. */}
      <Show when={tradingUi.brokerPicker()}>
        <BrokerPicker />
      </Show>
      <TradingToasts />
      <PluginToasts />
      <SavedFileToast />
      <Show when={symbolInfoFor()}>{(s) => <SymbolInfoDialog symbol={s()} onClose={() => setSymbolInfoFor(null)} />}</Show>
      <SavedLayoutDialogs layouts={layouts} activeId={activeTab().savedLayoutId} />
      <Show when={intervalDialog()}>
        {(d) => (
          <ChangeIntervalDialog
            initVal={d().initVal}
            selectOnInit={d().selectOnInit}
            current={interval()}
            isSupported={isChartableResolution}
            onApply={setInterval}
            onClose={() => setIntervalDialog(null)}
          />
        )}
      </Show>
      <Show when={symbolDialogOpen()}>
        <SymbolSearchDialog
          activeSymbol={chart.activeFullSymbol()}
          seedQuery={symbolSearchSeed()}
          onSelect={onSymbolPicked}
          onClose={() => { setSymbolDialogOpen(false); setCompareTarget(null); }}
        />
      </Show>
      <Show when={compareDialogOpen()}>
        <SymbolSearchDialog
          compare={{
            added: compareAdded,
            recent: compareRecent,
            add: (picked, placement) => {
              if (isFullSymbol(picked)) addCompare(picked.toUpperCase(), placement);
              else void toFullSymbol(picked).then((full) => addCompare(full, placement), (e) => console.warn(`[symbol] ${picked}: ${e}`));
            },
            remove: (id) => removeCompare(activeTab().id, activeTab().activePane, id),
          }}
          onSelect={() => {}}
          onClose={() => setCompareDialogOpen(false)}
        />
      </Show>
      <ConfirmInputsHost />
      <Show when={indicatorsDialogOpen()}>
        <IndicatorsDialog
          onAddIndicator={(id) => {
            // A script that asks for its inputs (points on the chart, Confirm Inputs): the dialog makes way for it.
            const entry = getIndicatorEntry(id);
            if (entry && confirmInputsOf(entry).length) setIndicatorsDialogOpen(false);
            addIndicator(id, indicatorsParent() ?? undefined);
          }}
          onClose={() => {
            setIndicatorsDialogOpen(false);
            setIndicatorsParent(null);
          }}
        />
      </Show>
      <Show when={settingsDialogOpen()}>
        <ChartPropertiesDialog
          onClose={() => {
            setSettingsDialogOpen(false);
            setSettingsDialogTab(undefined);
          }}
          initialTab={settingsDialogTab()}
          seed={chart.activeSettingsDraft()}
          chartType={chartType()}
          intraday={isIntradayResolution(interval())}
          symbol={symbol()}
          interval={interval()}
          onCommit={chart.commitChartSettings}
        />
      </Show>
      <Show when={appSettingsTab()}>
        {(initialTab) => (
          <AppSettingsDialog
            initialTab={initialTab()}
            tabParts={tabTitleParts()}
            onTabPartsChange={setTabTitleParts}
            themeSetting={themeSetting()}
            onThemeChange={setThemeSetting}
            onClose={() => setAppSettingsTab(null)}
          />
        )}
      </Show>
      <Show when={shortcutsOpen()}>
        <KeyboardShortcutsPanel onClose={() => setShortcutsOpen(false)} />
      </Show>
      <ZoomToast />
      <Show when={onboardingOpen()}>
        <AppOnboarding
          theme={theme()}
          themeSetting={themeSetting()}
          onThemeChange={setThemeSetting}
          onClose={() => setOnboardingOpen(false)}
        />
      </Show>
      <Show when={alertDialog()}>
        {(d) => (
          <AlertDialog
            editId={d().editId}
            symbol={d().symbol}
            price={d().price}
            indicatorId={d().indicatorId}
            compareSymbol={d().compareSymbol}
            drawingId={d().drawingId}
            interval={interval()}
            session={session()}
            onClose={() => setAlertDialog(null)}
          />
        )}
      </Show>
      {/* Settings → Alerts → "Automatically hide toasts" (focused pane, default
          on): off keeps a popup until it is closed. */}
      <UpdateRequiredBanner />
      <NewBuildBanner />
      <AlertToasts
        toasts={alertToasts()}
        autoHide={appearanceFrom(activePaneState().settings).autoHideToasts ?? true}
        onRemove={(ids) => setAlertToasts((list) => list.filter((t) => !ids.includes(t.id)))}
        onEdit={(editId) => setAlertDialog({ editId })}
        onSymbol={onSymbolPicked}
      />
    </div>
  );
}

export default App;
