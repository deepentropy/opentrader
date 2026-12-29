// Registers the saved-template default hook of the shared drawing core
// before any module reads tool defaults.
import { track } from "./data/analytics";
import { ALERTS_AVAILABLE } from "./data/alerts-available";
import "./window/drawings/templates";
import { batch, createEffect, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { HeaderToolbar } from "./window/header/HeaderToolbar";
import { HeaderMenu } from "./window/header/HeaderMenu";
import { buildIntervalMenu } from "./window/chart/custom-intervals";
import { HEADER_MENUS, type HeaderMenuDef } from "./window/header/header-menus/registry";
import { SymbolSearchDialog } from "./window/header/SymbolSearchDialog";
import { ChangeIntervalDialog } from "./window/chart/ChangeIntervalDialog";
import { IndicatorsDialog } from "./window/header/IndicatorsDialog";
import { ConfirmInputsHost } from "./window/chart/ConfirmInputsHost";
import { confirmInputsOf } from "./window/chart/confirm-inputs";
import { getIndicatorEntry, loadIndicatorLibrary } from "./window/chart/indicators/registry";
import { ChartPropertiesDialog } from "./window/header/ChartPropertiesDialog";
import { appearanceFrom, cloneDraft, saveChartSettingsDefaults, seedDraft, SETTINGS_FINGERPRINT, SETTINGS_REV, type Draft } from "./window/header/chart-settings";
import { activeChartProbe } from "./window/chart/active-chart";
import { openCreateAlertOnSelection } from "./window/shell/create-alert";
import { findTimezone } from "./data/timezones";
import { ChartGrid } from "./window/chart/ChartGrid";
import { LAYOUT_SPECS, layoutFromVariantId, variantIdForLayout, type LayoutId } from "./window/chart/layouts";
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
import { watchlistStore } from "./data/watchlist-store";
import { WindowControls } from "./window/shell/WindowControls";
import { DEFAULT_PANELS, reconcilePanes } from "./window/shell/tabs";
import { recordRecentSymbol } from "./data/recent-symbols";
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
import { CHART_TYPE_IDS, chartTypeAllowed, rememberSingleValueType, type ChartTypeId } from "./window/chart/chart-types";
import { forgetTickerInfo, isAdjusted, setAdjusted, isEconomicSymbol, tickCount, isChartableResolution, isFullSymbol, isIntradayInterval, isIntradayResolution, symbolServesResolution, tickerOf, shownTicker, closedListingOf, toFullSymbol, type SessionId } from "./data/datafeed";
import { displayTimeZone } from "./data/session";
import { tradeJournal } from "./data/trade-journal";
import { chartFrame } from "./data/trade-journal-calc";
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
import { emitAppEvent, onAppEvent, type AppEvents } from "./data/app-events";
import { setTimezone, timezone } from "./data/chart-timezone";
import { createAppTheme, createChartThemeSync } from "./window/shell/app-theme";
import { createAppTabs } from "./window/shell/app-tabs";
import { createTabLinkSync } from "./window/shell/tab-link-sync";
import { ScreenTabView } from "./window/screens/ScreenTabView";
import type { ScreenCharts } from "./window/screens/screen-charts";
import { createSavedLayouts } from "./window/shell/saved-layouts";
import { LayoutNamingDialog, SavedLayoutDialogs } from "./window/shell/SavedLayoutDialogs";
import { createUndoHistory, type PaneFields } from "./window/shell/undo-history";
import { createChartEdits } from "./window/shell/chart-edits";
import { installKeyboardShortcuts } from "./window/shell/keyboard-shortcuts";
import { installAppRequests } from "./window/shell/app-requests";
import { installLayoutSources } from "./window/shell/layout-sources";
import { ReplayToolbar } from "./window/replay/ReplayToolbar";
import { embedConfig } from "./embed/config";
import { chartLinkOf, type ChartLink } from "./data/chart-link";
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
import { events } from "./bindings";
import { recoverPluginSymbols, refreshPluginSessions } from "./data/session/symbol-sessions";
import { servedExchanges } from "./data/plugin-exchanges";
import { forgetUnknownSymbols } from "./data/unknown-symbols";
import { affects as pluginChangeAffects } from "./data/plugin-events";
import { wakeRetries } from "./data/connection";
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
  compareTarget,
  indicatorsDialogOpen,
  indicatorsParent,
  intervalDialog,
  oakPanelOpen,
  onRailTabSelect,
  openMenu,
  openMenuAt,
  openSymbolSearch,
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
  showPanels,
  shownPanels,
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
    patchActivePane,
    patchAllPanes,
    patchSyncGroupPanes,
    activePaneState,
    setActivePaneIndex,
    layoutSync,
  } = appTabs;

  // Panels are per tab (the reference app): the shown ones are kept in the active tab, a tab switch shows the next
  // tab's (a new tab's: the watchlist only). A tab saved before has none: the panels stay as they were.
  const startPanels = activeTab().panels;
  if (startPanels) showPanels(startPanels);
  createEffect(() => {
    const p = shownPanels();
    untrack(() => {
      const t = activeTab();
      if (JSON.stringify(t.panels) !== JSON.stringify(p)) appTabs.patchTab(t.id, { panels: p });
    });
  });
  createEffect(on(activeTabId, (id) => showPanels(tabById().get(id)?.panels ?? DEFAULT_PANELS), { defer: true }));

  // The shown watchlist is per tab too (the reference app, #387): kept in the active tab, a tab switch shows the next
  // tab's. A new tab, or one saved before, keeps the list shown when it opens.
  const startList = activeTab().watchlist;
  if (startList) watchlistStore.setActive(startList);
  createEffect(() => {
    const id = watchlistStore.activeId();
    untrack(() => {
      const t = activeTab();
      if (id && t.watchlist !== id) appTabs.patchTab(t.id, { watchlist: id });
    });
  });
  createEffect(on(activeTabId, (id) => {
    const list = tabById().get(id)?.watchlist;
    if (list) watchlistStore.setActive(list);
  }, { defer: true }));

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

  const interval = () => activePaneState().interval;

  // ── Tab syncing (colour link) ──────────────────────────────────────────
  const { broadcastLink, pushLinkSymbol, linkTab, unlinkTab, toggleLinkChannel } = createTabLinkSync(appTabs, windowLabel);

  // Symbol / interval honour the Sync-in-layout toggles: when on, the change
  // mirrors to every pane of the layout instead of just the focused one. Either
  // way the change then propagates to colour-linked tabs.
  /** A symbol, interval or chart type change of the active tab's charts, as one undo step (the reference app):
   *  the charts `change` set, before and after. */
  const undoablePaneChange = (field: "symbol" | "interval" | "chartType", label: string, change: () => void) => {
    const tab = activeTab();
    const was = new Map(tab.panes.map((p) => [p.id, p[field]]));
    change();
    const before: Record<string, PaneFields> = {};
    const after: Record<string, PaneFields> = {};
    for (const p of tabById().get(tab.id)?.panes ?? []) {
      if (!was.has(p.id) || was.get(p.id) === p[field]) continue;
      before[p.id] = { [field]: was.get(p.id) };
      after[p.id] = { [field]: p[field] };
    }
    if (Object.keys(after).length) undo.record({ kind: "pane-fields", tabId: tab.id, before, after, label, at: Date.now() });
  };
  const setInterval = (v: string) => {
    // Source-level gate: ignore intervals the datafeed can't serve (ticks,
    // ranges, too large a multiplier). The picker greys these out and
    // getBars rejects them too; this stops the remaining paths — keyboard
    // digit-entry, a stale persisted favourite — from ever applying an
    // unservable id.
    if (!isChartableResolution(v)) return;
    undoablePaneChange("interval", "change resolution", () => {
      if (layoutSync().interval) patchSyncGroupPanes({ interval: v });
      else patchActivePane({ interval: v });
    });
    broadcastLink("interval", v);
  };
  const symbol = () => activePaneState().symbol;
  const setSymbol = (v: string) => {
    // Authoritative selection timestamp for the perf logs — every path (mouse
    // click, keyboard ↓/Space, symbol search, link-sync) funnels through here,
    // unlike the watchlist row click handler.
    const w = window as unknown as { __clickT?: number; __clickSym?: string };
    w.__clickT = performance.now();
    w.__clickSym = v;
    console.log(`[select] ${v} @ ${w.__clickT.toFixed(0)}ms`);
    undoablePaneChange("symbol", "change symbol", () => {
      if (layoutSync().symbol) patchSyncGroupPanes({ symbol: v });
      else patchActivePane({ symbol: v });
    });
    broadcastLink("symbol", v);
  };

  const chartType = () => activePaneState().chartType;
  const setChartType = (v: ChartTypeId) => {
    // A type picked on a close-only symbol is the one such symbols take next.
    if (isEconomicSymbol(activePaneState().symbol)) rememberSingleValueType(v);
    undoablePaneChange("chartType", "change series style", () => patchActivePane({ chartType: v }));
  };
  // Bottom-bar RTH/ETH session — per focused pane (not a layout-sync
  // channel), so it only ever patches the active pane.
  const session = () => activePaneState().session;
  const setSession = (v: SessionId) => patchActivePane({ session: v });
  const layout = () => activeTab().layout;
  // Switching layout grows/shrinks the pane set to the template's cell count.
  const setLayout = (v: LayoutId) => patchActive(reconcilePanes(activeTab(), v));

  // ── Saved chart layouts ("Manage layouts" header dropdown) ───────────────
  // The drawing store is created below (its effects run after the autosave
  // one); the layouts only call it once App is set up.
  const layouts = createSavedLayouts(appTabs, {
    drawingsFor: (key) => drawingStore.drawingsFor(key),
    setSlice: (key, next, meta) => drawingStore.setSlice(key, next, meta),
  });
  const { layoutDirty, layoutName, saveActiveLayout, requestOpenLayout } = layouts;

  // "Maximize chart": enlarge the focused pane over the rest of the layout
  // (bottom-bar layoutFullscreen / Alt+Enter). Each tab keeps its own, as the
  // reference's tabs do (#420): leaving a tab and coming back finds the chart
  // still maximized. Like the reference it lives for the session only (not saved
  // with the layout) and a layout change in that tab ends it.
  const [maximizedTabs, setMaximizedTabs] = createSignal<ReadonlySet<string>>(new Set());
  const maximized = () => maximizedTabs().has(activeTabId());
  const setTabMaximized = (tabId: string, on: boolean) =>
    setMaximizedTabs((s) => {
      if (s.has(tabId) === on) return s;
      const next = new Set(s);
      if (on) next.add(tabId);
      else next.delete(tabId);
      return next;
    });
  // Keyed on the layout id per tab, not on tabs(): every tab patch (focusing a
  // pane, a scroll anchor, a symbol) would otherwise un-maximize.
  const tabLayouts = createMemo(
    () => new Map(tabs().map((t) => [t.id, t.layout] as const)),
    undefined,
    { equals: (a, b) => a.size === b.size && [...a].every(([id, l]) => b.get(id) === l) },
  );
  createEffect(
    on(tabLayouts, (now, before) => {
      for (const id of maximizedTabs()) {
        if (!now.has(id) || (before && before.get(id) !== now.get(id))) setTabMaximized(id, false);
      }
    }),
  );
  const toggleMaximize = () => setTabMaximized(activeTabId(), !maximized());

  /** The active chart's Chart Settings as a draft (the Settings dialog seed). */
  function activeSettingsDraft() {
    return seedDraft(activePaneState().settings, {
      timezone: timezone().label,
      adjusted: isAdjusted(),
      session: session(),
      scaleRatio: activeChartProbe()?.scaleRatio(),
    });
  }
  /** Commit Chart Settings to the active chart or every chart (Settings
   *  dialog Ok / Apply to all, chart template applied from the chart menu). */
  function commitChartSettings(draft: Draft, scope: "active" | "all") {
    // Symbol → Timezone drives the app-wide display timezone (one
    // axis timezone for the whole app, same signal as the bottom bar).
    const appearance = appearanceFrom(draft);
    const tzLabel = appearance.timezone;
    if (tzLabel && tzLabel !== timezone().label) {
      const tz = findTimezone(tzLabel);
      if (tz) setTimezone({ label: tz.label, iana: tz.iana });
    }
    // Symbol → "Adjust data for dividends" is the SAME app-wide flag
    // as the bottom-bar ADJ toggle — one feature,
    // two surfaces. Apply + refetch + let the button re-read.
    if (appearance.adjustDividends !== undefined && appearance.adjustDividends !== isAdjusted()) {
      setAdjusted(appearance.adjustDividends);
      emitAppEvent("chart-reload-data");
      emitAppEvent("adjusted-changed");
    }
    // Symbol → Session is the pane's RTH/ETH session (same state as
    // the bottom-bar session menu).
    const ses = appearance.session === "Extended" ? "ETH" : "RTH";
    if (ses !== session()) setSession(ses);
    (scope === "all" ? patchAllPanes : patchActivePane)({
      settings: cloneDraft(draft),
      settingsFp: SETTINGS_FINGERPRINT,
      settingsRev: SETTINGS_REV,
    });
    // Chart settings edits are saved as the defaults of new charts.
    saveChartSettingsDefaults(draft);
  }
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
    patchCompare,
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

  // A data plugin that connects again may describe its symbols otherwise (an update: #340's bar grid): each window
  // reads their sessions again and reloads its charts when one changed. The requests waiting for a plugin that was
  // not connected yet (restored charts and watchlists at start, #371) are asked again at once, and the symbols asked
  // for before their plugin served them are read from it (#409).
  const reloadCharts = () => emitAppEvent("chart-reload-data");
  onMount(() => {
    if (!isTauri()) return;
    const stop = events.pluginsChanged.listen(() => {
      forgetUnknownSymbols();
      forgetTickerInfo();
      wakeRetries();
      void refreshPluginSessions().then((changed) => changed && reloadCharts());
      void recoverPluginSymbols(servedExchanges, reloadCharts);
    });
    onCleanup(() => void stop.then((f) => f()));
  });

  // A data plugin reloaded its reference data (#400): the windows forget what they kept of those symbols alone.
  onMount(() => {
    if (!isTauri()) return;
    const stop = events.pluginSymbolInfoChanged.listen(({ payload }) => {
      const which = pluginChangeAffects(payload);
      const wereUnknown = forgetUnknownSymbols(which);
      forgetTickerInfo(which);
      // A chart of a symbol the plugin answered unknown (it was waiting for its login, #423) failed to load: it loads
      // again now that the plugin knows it.
      if (wereUnknown) reloadCharts();
      void refreshPluginSessions(which).then((changed) => changed && reloadCharts());
      void recoverPluginSymbols(servedExchanges, reloadCharts, which);
    });
    onCleanup(() => void stop.then((f) => f()));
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

  /** The focused pane's full name "EXCHANGE:TICKER" (the pane symbol itself
   *  once saved bare tickers are migrated, see app-tabs.ts). */
  const activeFullSymbol = (): string | undefined => {
    const s = symbol();
    return s && isFullSymbol(s) ? s : undefined;
  };

  // Trade journal: a trade goes to every chart of the tab (its symbol; the
  // interval that fits it, when asked, on the active chart), then each chart
  // frames it at its own interval once its bars are in.
  tradeJournal.setNavigator((r) => {
    batch(() => {
      if (activeTab().panes.some((p) => p.symbol !== r.symbol)) {
        undoablePaneChange("symbol", "change symbol", () => patchAllPanes({ symbol: r.symbol }));
        broadcastLink("symbol", r.symbol);
      }
      if (r.interval && r.interval !== interval() && symbolServesResolution(r.symbol, r.interval)) setInterval(r.interval);
    });
    const tab = activeTab();
    tab.panes.forEach((p, i) => {
      const { from, to } = chartFrame(r, p.interval);
      // Bar Replay and the caller's wait belong to the active chart.
      const own = i === tab.activePane ? { replayAt: r.replayAt, done: r.onFramed } : {};
      emitAppEvent("chart-show-range", { from, to, paneIndex: i, series: `${p.symbol}|${p.interval}`, ...own });
    });
  });
  onCleanup(() => tradeJournal.setNavigator(null));

  // Chart links (#350): the symbol and interval of a link on every chart of the shown tab (the web version opened on
  // `/chart/?symbol=…`, the reference site's way), or of a new tab (a link the desktop app opens, as the reference
  // app does). A symbol not found is still shown (its chart says so); an interval the symbol has not is left out.
  const showChartLink = (link: ChartLink, newTab: boolean) => {
    void toFullSymbol(link.symbol)
      .catch(() => link.symbol)
      .then((full) => {
        const iv = link.interval && symbolServesResolution(full, link.interval) ? link.interval : undefined;
        batch(() => {
          if (newTab || !activeTab().isChart) appTabs.newTab();
          patchAllPanes({ symbol: full, ...(iv ? { interval: iv } : {}) });
        });
        broadcastLink("symbol", full);
        if (iv) broadcastLink("interval", iv);
        if (link.study) void addLinkStudy(link.study, link.inputs ?? {});
      });
  };
  /** The screener panel's "Open in a tab": the panel closes, the window's screener tab shows the screener. */
  const openScreenerTab = () => {
    screenerPanel.setOpen(false);
    appTabs.newScreenTab("screener");
  };
  /** "Open chart" of a screen tab (Scalping Desk, Themes, Stock Screener): the symbol on this window's first chart tab, shown; on a
   *  new tab when the window has none. */
  const openSymbolInChartTab = (full: string) => {
    batch(() => {
      const chart = appTabs.tabs().find((t) => t.isChart && !t.lab);
      if (chart) appTabs.activateTab(chart.id);
      else appTabs.newTab();
      setSymbol(full);
    });
  };
  /** The strategy a link adds (a community backtest's "Open in OpenTrader"), its inputs given by id or title, at
   *  once: no confirm points, as the settings are given. */
  const addLinkStudy = async (typeId: string, inputs: NonNullable<ChartLink["inputs"]>) => {
    await loadIndicatorLibrary();
    const entry = getIndicatorEntry(typeId);
    if (!entry) return;
    const config = (entry.inputConfig ?? []) as { id: string; title?: string }[];
    const before = new Set(activePaneState().indicators);
    addIndicator(typeId, undefined, { confirm: false });
    const added = activePaneState().indicators.find((id) => !before.has(id));
    const values = Object.fromEntries(
      Object.entries(inputs).flatMap(([k, v]) => {
        const c = config.find((x) => x.id === k) ?? config.find((x) => x.title === k);
        return c ? [[c.id, v]] : [];
      }),
    );
    if (added && Object.keys(values).length) patchStudyInputs(activeTab().id, activeTab().activePane, added, values);
  };
  /** A link the app opens: a Community post (its panel) or a chart (a new tab). */
  const openLink = (link: OpenedLink) => {
    if ("chart" in link) return showChartLink(link.chart, true);
    setActiveRailTab("community");
    requestOpenPost(link.post, { openChart: true });
  };
  if (!embed && !isTauri()) {
    const link = chartLinkOf(location.search);
    if (link) showChartLink(link, false);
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

  // Symbol notes (#301): a note keeps the shown charts; a click on it puts them back, each chart framed on its span
  // once its data is in (the charts a larger template adds listen from their first frame).
  setNotesChartHost({
    view: () => {
      const tab = activeTab();
      if (!tab.isChart) return null;
      const q: AppEvents["chart-view-query"] = { ranges: {} };
      emitAppEvent("chart-view-query", q);
      return {
        layout: tab.layout,
        activePane: tab.activePane,
        panes: tab.panes.map((p, i) => ({ symbol: p.symbol, interval: p.interval, ...q.ranges[i] })),
      };
    },
    show: (view) => {
      if (!(view.layout in LAYOUT_SPECS)) return;
      batch(() => {
        const r = reconcilePanes(activeTab(), view.layout as LayoutId);
        const panes = r.panes.map((p, i) => {
          const v = view.panes[i];
          if (!v) return p;
          const next = { ...p, symbol: v.symbol, interval: symbolServesResolution(v.symbol, v.interval) ? v.interval : p.interval };
          // The chart's own last view would frame it after its data loads: the note's span does.
          if (v.from !== undefined) {
            delete next.visibleLogicalRange;
            delete next.initialScale;
          }
          return next;
        });
        patchActive({ ...r, panes, activePane: Math.min(view.activePane, panes.length - 1) });
      });
      setTimeout(() => {
        view.panes.forEach((v, i) => {
          const p = activeTab().panes[i];
          if (p && v.from !== undefined && v.to !== undefined)
            emitAppEvent("chart-show-range", { from: v.from, to: v.to, paneIndex: i, series: `${p.symbol}|${p.interval}` });
        });
      }, 0);
    },
  });
  onCleanup(() => setNotesChartHost(null));

  // The order ticket's default symbol; it closes with Bar Replay.
  createEffect(() => tradingUi.setActiveSymbol(activeFullSymbol() ?? symbol()));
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

  /** A picked symbol: the full name "EXCHANGE:TICKER" from the search dialog,
   *  the watchlist and the static catalog; a bare ticker (screener rows) gets
   *  its primary listing first. */
  function onSymbolPicked(picked: string) {
    const target = compareTarget();
    setCompareTarget(null);
    setSymbolDialogOpen(false);
    const apply = (full: string) => {
      if (target) {
        recordRecentSymbol("compare", full);
        patchCompare(target.tabId, target.paneIndex, target.id, { symbol: full });
      } else {
        recordRecentSymbol("search", full);
        setSymbol(full);
      }
    };
    if (isFullSymbol(picked)) apply(picked.toUpperCase());
    else void toFullSymbol(picked).then(apply, (e) => console.warn(`[symbol] ${picked}: ${e}`));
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
        setSymbol: (full) => {
          recordRecentSymbol("search", full);
          setSymbol(full);
        },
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
        setSymbol: (full) => {
          recordRecentSymbol("search", full);
          setSymbol(full);
        },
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
        activeSettingsDraft,
        commitChartSettings,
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
      onChangeSymbol: () => openSymbolSearch(null),
      onChangeInterval: () => setIntervalDialog({ initVal: interval(), selectOnInit: true }),
      onSetInterval: setInterval,
      onChangeCompareSymbol: (tabId, paneIndex, id) => {
        setCompareTarget({ tabId, paneIndex, id });
        openSymbolSearch(null);
      },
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
            onOpenIndicators={() => {
              setIndicatorsParent(null);
              setIndicatorsDialogOpen(true);
            }}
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
        onOpenChart={openSymbolInChartTab}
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
          display: screenerPanel.open() && screenerPanel.placement() === "right" && screenerPanel.fullscreen() ? "none" : undefined,
        }}
      >
      <Show when={!embed?.hideTopToolbar}>
      <HeaderToolbar
        embed={
          embed
            ? {
                symbolSearch: embed.allowSymbolChange,
                snapshot: !embed.hideSnapshotButton,
                onPopup: embed.popupButton ? () => openEmbedPopup(embed, activeFullSymbol() ?? symbol(), interval()) : undefined,
              }
            : undefined
        }
        symbol={shownTicker(symbol())}
        closedSymbol={closedListingOf(symbol())?.last}
        interval={interval()}
        chartType={chartType()}
        onChartTypeChange={setChartType}
        chartTypeAvailable={(id) => chartTypeAllowed(id, isEconomicSymbol(activeFullSymbol() ?? symbol()), tickCount(interval()))}
        layout={layout()}
        onIntervalChange={setInterval}
        intervalAvailable={(id) => symbolServesResolution(activeFullSymbol() ?? symbol(), id)}
        onMenuOpen={openMenuAt}
        onSymbolSearch={() => openSymbolSearch(null)}
        onOpenIndicators={() => {
          setIndicatorsParent(null);
          setIndicatorsDialogOpen(true);
        }}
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
              maximized={maximizedTabs().has(tabId)}
              onToggleMaximize={toggleMaximize}
              sizes={tab().layoutSizes?.[tab().layout]}
              onSizes={(sizes) => changeLayoutSizes(tabId, sizes)}
              theme={theme()}
              timeZone={timezone().iana}
              timeZoneLabel={timezone().label}
              chartEdits={chartEdits}
              drawingStore={drawingStore}
              onChangeCompareSymbol={(i, id) => {
                setCompareTarget({ tabId, paneIndex: i, id });
                openSymbolSearch(null);
              }}
              linkSyncVisible={tab().panes.length > 1 && (tab().sync.symbol || tab().sync.interval)}
              onChangeInterval={() => setIntervalDialog({ initVal: interval(), selectOnInit: true })}
              onSetInterval={setInterval}
              onChangeSymbol={() => {
                // The press focused this pane (ChartGrid capture): the search
                // changes its symbol, like the header symbol button.
                openSymbolSearch(null);
              }}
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
                  timeZone={displayTimeZone(timezone().label, timezone().iana, activeFullSymbol() ?? symbol())}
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
          <Show when={screenerPanel.open() && screenerPanel.placement() === "bottom"}>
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
            timezoneIana={displayTimeZone(timezone().label, timezone().iana, activeFullSymbol() ?? symbol())}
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
            symbol={activeFullSymbol() ?? symbol()}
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
            timeZone={{ label: timezone().label, iana: displayTimeZone(timezone().label, timezone().iana, activeFullSymbol() ?? symbol()) }}
          />
        </div>
        {/* activeSymbol falls back to the bare ticker: most watchlist symbols
            aren't in the static SYMBOLS set, so activeFullSymbol() is undefined
            for them — without this the WatchlistDetail panel gets no symbol and
            stays blank. WatchlistDetail/Watchlist both accept the bare form. */}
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
                activeSymbol={activeFullSymbol() ?? symbol()}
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
          activeSymbol={activeFullSymbol() ?? symbol()}
          activeTicker={symbol()}
          onSymbolSelect={onSymbolPicked}
          onAddCompare={addCompareFromList}
          interval={interval()}
          timeZone={displayTimeZone(timezone().label, timezone().iana, activeFullSymbol() ?? symbol())}
          onIntervalSelect={setInterval}
          drawings={drawings()}
          selectedDrawingId={selectedDrawingId()}
          setSelectedDrawingId={setSelectedDrawingId}
          updateDrawing={updateDrawing}
          removeDrawing={removeDrawing}
          moveDrawing={moveDrawingToDisplayIndex}
          cloneDrawing={cloneDrawing}
          pressedTab={(id) =>
            (id === "screener-dialog-button" && screenerPanel.open()) ||
            (id === "trade-journal-button" && tradeJournal.open()) ||
            (id === "assistant-button" && assistantPanel.open())
          }
          collapsedTab={(id) => (id === "screener-dialog-button" && screenerPanel.collapsed()) || (id === "assistant-button" && assistantPanel.collapsed())}
          onOpenAlertSettings={() => setAppSettingsTab("alerts")}
        />
        </Show>
      </div>
      </div>
      <Show when={screenerPanel.open() && screenerPanel.placement() === "right"}>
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
          intervalAvailable={(id) => symbolServesResolution(activeFullSymbol() ?? symbol(), id)}
          chartTypeAvailable={(id) => chartTypeAllowed(id as ChartTypeId, isEconomicSymbol(activeFullSymbol() ?? symbol()), tickCount(interval()))}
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
          activeSymbol={activeFullSymbol()}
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
          seed={activeSettingsDraft()}
          chartType={chartType()}
          intraday={isIntradayResolution(interval())}
          symbol={activeFullSymbol() ?? symbol()}
          interval={interval()}
          onCommit={commitChartSettings}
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
