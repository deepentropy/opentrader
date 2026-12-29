// Registers the saved-template default hook of the shared drawing core
// before any module reads tool defaults.
import { track } from "./data/analytics";
import "./window/drawings/templates";
import { createSignal, For, lazy, onCleanup, Show, untrack } from "solid-js";
import { HeaderToolbar } from "./window/header/HeaderToolbar";
import { HeaderMenu } from "./window/header/HeaderMenu";
import { HEADER_MENUS } from "./window/header/header-menus/registry";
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
import { WindowControls } from "./window/shell/WindowControls";
import { createMaximizedTabs, createTabPanels, railButtonCollapsed, railButtonPressed, screenerDockedAt } from "./window/shell/tab-panels";
import { AppSettingsDialog } from "./window/header/AppSettingsDialog";
import { AlertDialog } from "./window/alerts/AlertDialog";
import { AlertToasts } from "./window/alerts/AlertToast";
import { UpdateRequiredBanner } from "./window/shell/UpdateRequiredBanner";
import { NewBuildBanner } from "./window/shell/NewBuildBanner";
import { loadTabTitleParts, onTabTitlePartsChanged, saveTabTitleParts, type TabTitlePartState } from "./window/shell/tab-title";
import { reopenLabel } from "./window/shell/closed-stack";
import { currentWindowLabel, isTauri, toggleFullscreen } from "./window/shell/window-bridge";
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
import { screenerPanel } from "./data/screener-store";
import { chartTypeAllowed, type ChartTypeId } from "./window/chart/chart-types";
import { isEconomicSymbol, tickCount, isChartableResolution, isFullSymbol, isIntradayInterval, isIntradayResolution, symbolServesResolution, tickerOf, shownTicker, closedListingOf, toFullSymbol } from "./data/datafeed";
import { LayoutNameDialog } from "./window/header/LayoutNameDialog";
import { DialogHost } from "./components/Dialogs";
import { emitAppEvent } from "./data/app-events";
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
import { createHeaderMenus } from "./window/shell/header-menus";
import { createAppHosts, installReplayHosts, installWindowHosts } from "./window/shell/app-hosts";
import { ReplayToolbar } from "./window/replay/ReplayToolbar";
import { embedConfig } from "./embed/config";
import { openEmbedPopup } from "./embed/host";
import { EmbedSidePanel } from "./embed/EmbedSidePanel";
import { replayEnabled, replayToolbarShown } from "./data/replay";
import { ReplaySettingsDialog } from "./window/replay/ReplaySettingsDialog";
import { ReplayEndDialog } from "./window/replay/ReplayEndDialog";
import { OrderTicket } from "./window/trading/OrderTicket";
import { BrokerPicker } from "./window/trading/BrokerPicker";
import { TradingToasts } from "./window/trading/TradingToasts";
import { PluginToasts } from "./window/shell/PluginToasts";
import { SavedFileToast } from "./window/shell/SavedFileToast";
import { tradingUi } from "./data/trading/trading-ui";
import { pluginBroker } from "./data/trading/plugin-broker";
import { createDrawingStore } from "./window/drawings/drawing-store";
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
  setSymbolDialogOpen,
  setSymbolInfoFor,
  setTemplateNameDialogOpen,
  settingsDialogOpen,
  settingsDialogTab,
  symbolDialogOpen,
  symbolInfoFor,
  symbolSearchSeed,
  templateNameDialogOpen,
} from "./window/shell/app-dialogs";

function App() {
  // A chart embedded in another website (#338): its settings, or null.
  const embed = embedConfig();
  // App theme, set before the charts are created (see app-theme.ts).
  const { theme, themeSetting, setThemeSetting, observeTheme } = createAppTheme();

  // ── Multi-tab shell ───────────────────────────────────────────────────
  // The active tab's fields back the chart tools created below, so the rest
  // of App reads `symbol()`/`interval()`/… of the focused pane (see
  // app-tabs.ts, pane-changes.ts).
  const windowLabel = currentWindowLabel();
  const appTabs = createAppTabs(windowLabel);
  const {
    tabs,
    activeTabId,
    activeTab,
    tabById,
    gridTabIds,
    activePaneState,
    setActivePaneIndex,
  } = appTabs;

  // Each tab keeps its panels and its watchlist (see tab-panels.ts).
  const { openScreenerTab } = createTabPanels(appTabs);

  // The hosts are listed in app-hosts.ts, in three steps: this one needs the window alone.
  installWindowHosts(windowLabel);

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

  // Active indicators on the chart — an ordered list of library registry ids
  // (see window/chart/indicators/registry.ts). Per-PANE (each chart cell
  // carries its own studies).
  const indicators = () => activePaneState().indicators;

  // Second step of the hosts: Bar Replay reads the tabs.
  installReplayHosts(appTabs);

  // ── Undo / redo, drawings, chart edits ─────────────────────────────────
  // Undo entries are applied by the chart edits (created below; only called
  // once App is set up).
  const undo = createUndoHistory((e, side) => chartEdits.applyUndoEntry(e, side));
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
  const { symbol, interval, chartType, session, layout, setSymbol, setInterval, setChartType, setSession, onSymbolPicked } = chart;
  // The OakScript editor in a tab or in a window of its own (#325).
  const editorPlacements = createEditorPlacements({ tabs: appTabs, edits: chartEdits, editorOpen: oakPanelOpen, setEditorOpen: setOakPanelOpen });
  // Third step: the hosts that act on the tabs, the charts and the drawings.
  const hosts = createAppHosts({ windowLabel, embed, tabs: appTabs, undo, drawings: drawingStore, edits: chartEdits, layouts, chart, observeTheme, setThemeSetting });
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

  // App onboarding (loaded when shown).
  const AppOnboarding = lazy(() => import("./window/shell/AppOnboarding").then((m) => ({ default: m.AppOnboarding })));
  // Main series / compared symbol menu "Symbol info…" (loaded on first use).
  const SymbolInfoDialog = lazy(() => import("./window/chart/SymbolInfoDialog").then((m) => ({ default: m.SymbolInfoDialog })));

  // ── Header dropdowns (see header-menus.ts) ─────────────────────────────
  const menus = createHeaderMenus({ tabs: appTabs, chart, layouts, edits: chartEdits, embedded: !!embed });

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
          onOpenLink={hosts.openLink}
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
      <Show when={openMenu() && menus.openDef() && anchorRect()}>
        <HeaderMenu
          menu={menus.openDef()!}
          menuId={openMenu()!}
          anchor={anchorRect()!}
          selectedRowId={menus.selectedRow()}
          intervalAvailable={chart.intervalAvailable}
          chartTypeAvailable={(id) => chart.chartTypeAvailable(id as ChartTypeId)}
          onSelect={menus.select}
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
        toasts={hosts.alertToasts()}
        autoHide={appearanceFrom(activePaneState().settings).autoHideToasts ?? true}
        onRemove={hosts.removeAlertToasts}
        onEdit={(editId) => setAlertDialog({ editId })}
        onSymbol={onSymbolPicked}
      />
    </div>
  );
}

export default App;
