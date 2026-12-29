/*
 * The window's hosts: what App starts, registers and listens to besides drawing its page. The stores that need the
 * window's tabs or charts (Bar Replay, the trade journal, the symbol notes, the diagnostics, the order ticket), the
 * bridges that act on it (the coding agents' endpoint and the AI assistant, the community's shared charts, the page
 * around an embedded chart, the links the app opens, the screener's own window, tabs dragged between windows), the
 * listeners (keyboard shortcuts, the charts' and panels' requests, the data plugins' changes) and what the main
 * window runs for the whole app (the alerts, the plugins' questions and watchlists, the synced folders).
 *
 * One list, in three steps, because the order is part of the behaviour: effects and mounts run in the order they
 * are created, so each step is called by App where its hosts were created before, and lists them in that order.
 * Called under App's owner (the effects, mounts and cleanups live with it).
 */
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import { showNotice } from "../../components/Dialogs";
import { installDialogDrag } from "../../components/dialog-drag";
import { whenAlertLeader } from "../../data/alert-backend";
import { onAlertFire, startAlertEngine } from "../../data/alert-engine";
import { ALERTS_AVAILABLE } from "../../data/alerts-available";
import { chartLinkOf } from "../../data/chart-link";
import { setChartBridge } from "../../data/community/chart-share";
import { requestOpenPost } from "../../data/community/notifications";
import { startDeepLinks, type OpenedLink } from "../../data/deep-link";
import { setDiagnosticsHost } from "../../data/diagnostics";
import { startLocalFolderSync } from "../../data/local-folders";
import { startPluginRefresh } from "../../data/plugin-refresh";
import { startPluginListSync } from "../../data/plugin-watchlists";
import { replayEnabled, setReplaySessionStore, setReplayTabSource } from "../../data/replay";
import { startScreenAlerts } from "../../data/screen-alerts";
import { screenerPanel, type ScreenerPlacement } from "../../data/screener-store";
import { setNotesChartHost } from "../../data/symbol-notes";
import { tradeJournal } from "../../data/trade-journal";
import { pluginBroker } from "../../data/trading/plugin-broker";
import { replayBroker } from "../../data/trading/replay-broker";
import { tradingUi } from "../../data/trading/trading-ui";
import { onListFull } from "../../data/watchlist-limit";
import type { EmbedConfig } from "../../embed/config";
import { installEmbedHost, seedEmbedWatchlist } from "../../embed/host";
import type { AlertToastData } from "../alerts/AlertToast";
import type { DrawingStore } from "../drawings/drawing-store";
import { createChartBridge } from "../right-rail/community/chart-bridge";
import { warnListFull } from "../right-rail/watchlist/list-full";
import { SCREENER_PLACE_EVENT } from "../screener/ScreenerPanel";
import { SCREENER_PICK_EVENT } from "../screener/ScreenerWindow";
import { openFirstStartOnboarding, setActiveRailTab } from "./app-dialogs";
import { installAppRequests, installOpenRequests } from "./app-requests";
import type { AppTabs } from "./app-tabs";
import type { ThemeSetting } from "./app-theme";
import type { ChartEdits } from "./chart-edits";
import { installCloudSyncPrompts } from "./cloud-sync-prompts";
import { installKeyboardShortcuts } from "./keyboard-shortcuts";
import { installLayoutSources } from "./layout-sources";
import type { ChartTools } from "./pane-changes";
import { startPluginPrompts } from "./plugin-prompts";
import type { SavedLayouts } from "./saved-layouts";
import { initShellBus } from "./shell-bus";
import type { UndoHistory } from "./undo-history";
import { initWindowStorageCleanup, isTauri, openScreenerWindow } from "./window-bridge";

/** What the window hands its hosts: built once by App, each host takes what it needs from it. */
export type AppHost = {
  windowLabel: string;
  /** A chart embedded in another website (#338): its settings, or null. */
  embed: EmbedConfig | null;
  tabs: AppTabs;
  undo: UndoHistory;
  drawings: DrawingStore;
  edits: ChartEdits;
  layouts: SavedLayouts;
  chart: ChartTools;
  /** The app theme (app-theme.ts): followed from the mount; set by the page around an embedded chart. */
  observeTheme: () => void;
  setThemeSetting: (t: ThemeSetting) => void;
};

/** First step, once the window has its tabs: the hosts that need the window alone. */
export function installWindowHosts(windowLabel: string): void {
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
}

/** Second step, before the undo history and the drawings are created: Bar Replay reads the tabs. */
export function installReplayHosts(tabs: Pick<AppTabs, "activeTabId" | "activeTab" | "tabById" | "patchTab">): void {
  // Each tab has its own Bar Replay; the toolbar shows the shown tab's.
  setReplayTabSource(tabs.activeTabId);
  // A Bar Replay left with "Save this replay" is kept on its tab (the layout).
  setReplaySessionStore({
    load: (tabId) => tabs.tabById().get(tabId)?.replaySession ?? null,
    save: (tabId, s) => {
      if (tabs.tabById().has(tabId)) tabs.patchTab(tabId, { replaySession: s ?? undefined });
    },
    restoreCharts: (s) => {
      const tab = tabs.activeTab();
      const panes = tab.panes.map((p) => {
        const c = s.charts.find((x) => x.uid === p.id);
        return c ? { ...p, symbol: c.symbol, interval: c.interval, session: c.session as typeof p.session } : p;
      });
      const first = tab.panes.findIndex((p) => p.id === s.charts[0]?.uid);
      tabs.patchTab(tab.id, { panes, ...(first >= 0 ? { activePane: first } : {}) });
    },
  });
}

/** Third step, once the window has its undo history, drawings, chart edits and chart tools: every other host. */
export function createAppHosts(h: AppHost) {
  const { windowLabel, embed, tabs, undo, drawings, edits, layouts, chart } = h;
  const mainDesktopWindow = () => isTauri() && windowLabel === "main";

  // Replay trading settings changes are undo steps.
  replayBroker.setSettingsUndo((paneId, before, after, label) => undo.commit({ kind: "replay-settings", paneId, before, after, label, at: Date.now() }));
  // Settings > About > Copy diagnostic info and the get_diagnostics agent tool read the tabs and drawings.
  setDiagnosticsHost({ tabs, drawings });

  // App onboarding: once on the desktop app's first start, in the main window; then from the main menu.
  onMount(() => { if (mainDesktopWindow()) openFirstStartOnboarding(); });

  // The data plugins changed: each window reads again what depends on them (see data/plugin-refresh.ts).
  onMount(() => {
    if (isTauri()) onCleanup(startPluginRefresh());
  });

  // Plugins' questions to the user (a broker login's code): asked in the main window.
  onMount(() => {
    if (mainDesktopWindow()) onCleanup(startPluginPrompts());
  });
  // Data plugins' watchlists (#381): the main window keeps the opened ones up to date.
  onMount(() => {
    if (mainDesktopWindow()) onCleanup(startPluginListSync());
  });

  // Synced folders of CSV files (#267): the main window keeps them in sync.
  onMount(() => {
    if (mainDesktopWindow()) onCleanup(startLocalFolderSync((text) => showNotice({ title: "Local data", text })));
  });

  // A symbol's info dialog and a script's source, asked by the charts.
  onCleanup(installOpenRequests());

  // Trade journal: a trade goes to every chart of the tab.
  tradeJournal.setNavigator(chart.showTrade);
  onCleanup(() => tradeJournal.setNavigator(null));

  /** A link the app opens: a Community post (its panel) or a chart (a new tab). */
  const openLink = (link: OpenedLink) => {
    if ("chart" in link) return chart.showChartLink(link.chart, true);
    setActiveRailTab("community");
    requestOpenPost(link.post, { openChart: true });
  };
  // The web version opened on a chart link shows it on the shown tab.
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
  createEffect(() => tradingUi.setActiveSymbol(chart.symbol()));
  // A tab switch only hides it: the tab left keeps its replay.
  createEffect(
    on([tabs.activeTabId, replayEnabled], ([tab, on], prev) => {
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
    const off = listen<{ ticker: string }>(SCREENER_PICK_EVENT, (e) => chart.onSymbolPicked(e.payload.ticker));
    const offPlace = listen<{ placement: ScreenerPlacement }>(SCREENER_PLACE_EVENT, (e) => {
      screenerPanel.setPlacement(e.payload.placement);
      screenerPanel.setOpen(true);
    });
    onCleanup(() => {
      void off.then((f) => f());
      void offPlace.then((f) => f());
    });
  }

  onMount(() => onCleanup(initShellBus({ stripIndexAt: tabs.stripIndexAt, insertTab: tabs.insertTab })));

  // Settings > Coding agents: the agent tool calls the endpoint hands this window (src/agent/), and the AI assistant
  // panel's.
  onMount(() => {
    if (!isTauri()) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void Promise.all([import("../../agent/bridge"), import("../../data/assistant/session")]).then(([{ createAgentServer, installAgentBridge }, { setAssistantHost }]) => {
      if (gone) return;
      const server = createAgentServer({ tabs, edits, drawings, setSymbol: chart.openSymbol, setInterval: chart.setInterval, layouts });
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
    setChartBridge(createChartBridge({ tabs, drawings, setSymbol: chart.openSymbol, setInterval: chart.setInterval }));
    onCleanup(() => setChartBridge(null));
  });

  // Popups of the alerts that fired (in addition to the log + sound), oldest first.
  const [alertToasts, setAlertToasts] = createSignal<AlertToastData[]>([]);

  onMount(() => {
    h.observeTheme();

    onCleanup(
      installKeyboardShortcuts({
        tabs,
        symbol: chart.symbol,
        interval: chart.interval,
        session: chart.session,
        setSession: chart.setSession,
        undo: undo.undo,
        redo: undo.redo,
        saveLayout: () => layouts.saveActiveLayout(),
        openLayoutBrowser: () => layouts.setLayoutBrowserOpen(true),
      }),
    );

    onCleanup(
      installAppRequests({
        tabs,
        activeSettingsDraft: chart.activeSettingsDraft,
        commitChartSettings: chart.commitChartSettings,
        removeAllIndicators: edits.removeAllIndicators,
        setSession: chart.setSession,
      }),
    );
    // Chart menus: sources added / applied to the entire layout, pasted
    // sources, "Move chart".
    onCleanup(installLayoutSources(tabs, undo, drawings));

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
          symbol: chart.symbol,
          interval: chart.interval,
          charts: () => tabs.activeTab().panes.map((p) => ({ symbol: p.symbol, interval: p.interval })),
          setSymbol: chart.setSymbol,
          setChartSymbols: (list) => tabs.patchActive({ panes: tabs.activeTab().panes.map((p, i) => (list[i] && list[i] !== p.symbol ? { ...p, symbol: list[i] } : p)) }),
          setInterval: chart.setInterval,
          setChartType: chart.setChartType,
          setTheme: h.setThemeSetting,
        }),
      );
    }
    let toastSeq = 0;
    const offFire = onAlertFire((f) => {
      setAlertToasts((list) => [...list, { id: `${f.time}-${++toastSeq}`, alertId: f.alertId, symbol: f.symbol, message: f.message, time: f.time, sound: f.sound }]);
    });
    onCleanup(offFire);
  });

  return {
    openLink,
    alertToasts,
    /** Alert popups closed (by the user, or after their time). */
    removeAlertToasts: (ids: string[]) => setAlertToasts((list) => list.filter((t) => !ids.includes(t.id))),
  };
}
