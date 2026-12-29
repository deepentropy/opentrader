import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import type { AppHost } from "../app-hosts";
import type { TabChart } from "../tabs";

// The browser build: effects and mounts run (the server build Node resolves to never runs them).
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/solid.js" as string));

// Every host is replaced by a line in `log`: the test reads the order they are started in.
const t = vi.hoisted(() => {
  const log: string[] = [];
  const off = () => {};
  return {
    log,
    off,
    desktop: true,
    /** A host's start: writes its name, gives back a stop. */
    start: (name: string) => () => (log.push(name), off),
    fire: null as ((f: { time: number; alertId: string; symbol: string; message: string; sound: string }) => void) | null,
    replayStore: null as { restoreCharts: (s: unknown) => void } | null,
  };
});
vi.mock("@tauri-apps/api/event", () => ({ listen: (name: string) => (t.log.push(`listen ${name}`), Promise.resolve(t.off)) }));
vi.mock("../../../components/Dialogs", () => ({ showNotice: () => {} }));
vi.mock("../../../components/dialog-drag", () => ({ installDialogDrag: t.start("dialog drag") }));
vi.mock("../../../data/alert-backend", () => ({ whenAlertLeader: (_w: string, start: () => void) => (t.log.push("alert leader"), start()) }));
vi.mock("../../../data/alert-engine", () => ({
  startAlertEngine: t.start("alert engine"),
  onAlertFire: (fn: typeof t.fire) => (t.log.push("alert toasts"), (t.fire = fn), t.off),
}));
vi.mock("../../../data/alerts-available", () => ({ ALERTS_AVAILABLE: true }));
vi.mock("../../../data/chart-link", () => ({ chartLinkOf: (query: string) => (query ? { symbol: query.slice(1) } : null) }));
vi.mock("../../../data/community/chart-share", () => ({ setChartBridge: (b: unknown) => void (b && t.log.push("chart bridge")) }));
vi.mock("../../../data/community/notifications", () => ({ requestOpenPost: (id: string) => void t.log.push(`post ${id}`) }));
vi.mock("../../../data/deep-link", () => ({ startDeepLinks: () => (t.log.push("deep links"), Promise.resolve(t.off)) }));
vi.mock("../../../data/diagnostics", () => ({ setDiagnosticsHost: t.start("diagnostics") }));
vi.mock("../../../data/local-folders", () => ({ startLocalFolderSync: t.start("local folders") }));
vi.mock("../../../data/plugin-refresh", () => ({ startPluginRefresh: t.start("plugin refresh") }));
vi.mock("../../../data/plugin-watchlists", () => ({ startPluginListSync: t.start("plugin lists") }));
vi.mock("../../../data/replay", () => ({
  replayEnabled: () => true,
  setReplayTabSource: t.start("replay tab"),
  setReplaySessionStore: (s: typeof t.replayStore) => (t.log.push("replay sessions"), (t.replayStore = s)),
}));
vi.mock("../../../data/screen-alerts", () => ({ startScreenAlerts: t.start("screen alerts") }));
vi.mock("../../../data/screener-store", () => ({ screenerPanel: { open: () => false, placement: () => "right", setOpen: () => {}, setPlacement: () => {} } }));
vi.mock("../../../data/symbol-notes", () => ({ setNotesChartHost: (h: unknown) => void (h && t.log.push("notes")) }));
vi.mock("../../../data/trade-journal", () => ({ tradeJournal: { setNavigator: (n: unknown) => void (n && t.log.push("journal")) } }));
vi.mock("../../../data/trading/plugin-broker", () => ({ pluginBroker: { status: () => null } }));
vi.mock("../../../data/trading/replay-broker", () => ({ replayBroker: { setSettingsUndo: t.start("replay settings undo") } }));
vi.mock("../../../data/trading/trading-ui", () => ({ tradingUi: { setActiveSymbol: (s: string) => void t.log.push(`ticket ${s}`), closeTicket: t.start("ticket closed") } }));
vi.mock("../../../data/watchlist-limit", () => ({ onListFull: t.start("list full") }));
vi.mock("../../../embed/host", () => ({ installEmbedHost: t.start("embed host"), seedEmbedWatchlist: t.start("embed watchlist") }));
vi.mock("../../right-rail/community/chart-bridge", () => ({ createChartBridge: () => ({}) }));
vi.mock("../../right-rail/watchlist/list-full", () => ({ warnListFull: () => {} }));
vi.mock("../../screener/ScreenerPanel", () => ({ SCREENER_PLACE_EVENT: "place" }));
vi.mock("../../screener/ScreenerWindow", () => ({ SCREENER_PICK_EVENT: "pick" }));
vi.mock("../app-dialogs", () => ({ openFirstStartOnboarding: t.start("onboarding"), setActiveRailTab: (id: string) => void t.log.push(`rail ${id}`) }));
vi.mock("../app-requests", () => ({ installAppRequests: t.start("requests"), installOpenRequests: t.start("open requests") }));
vi.mock("../cloud-sync-prompts", () => ({ installCloudSyncPrompts: t.start("cloud sync prompts") }));
vi.mock("../keyboard-shortcuts", () => ({ installKeyboardShortcuts: t.start("shortcuts") }));
vi.mock("../layout-sources", () => ({ installLayoutSources: t.start("layout sources") }));
vi.mock("../plugin-prompts", () => ({ startPluginPrompts: t.start("plugin prompts") }));
vi.mock("../shell-bus", () => ({ initShellBus: t.start("shell bus") }));
vi.mock("../window-bridge", () => ({
  isTauri: () => t.desktop,
  openScreenerWindow: () => {},
  initWindowStorageCleanup: () => (t.log.push("storage cleanup"), Promise.resolve(t.off)),
}));
vi.mock("../../../agent/bridge", () => ({ createAgentServer: () => ({}), installAgentBridge: t.start("agent bridge") }));
vi.mock("../../../data/assistant/session", () => ({ setAssistantHost: t.start("assistant") }));

const { createAppHosts, installReplayHosts, installWindowHosts } = await import("../app-hosts");

const pane = (id: string) => ({ id, symbol: "NASDAQ:AAPL", interval: "1D", session: "RTH" });
function windowTabs() {
  let tab = { id: "t1", activePane: 0, panes: [pane("a"), pane("b")] } as unknown as TabChart;
  return {
    tab: () => tab,
    tabs: {
      activeTabId: () => tab.id,
      activeTab: () => tab,
      tabById: () => new Map([[tab.id, tab]]),
      patchTab: (_id: string, patch: Partial<TabChart>) => void (tab = { ...tab, ...patch }),
      patchActive: () => {},
      stripIndexAt: () => 0,
      insertTab: () => {},
    },
  };
}
const links: unknown[][] = [];
/** The window's hosts as App starts them, in its three steps. */
function start(windowLabel: string, embed: object | null = null) {
  const w = windowTabs();
  const host = {
    windowLabel,
    embed,
    tabs: w.tabs,
    undo: { undo: () => {}, redo: () => {}, commit: () => {} },
    drawings: {},
    edits: { removeAllIndicators: () => {} },
    layouts: { saveActiveLayout: () => {}, setLayoutBrowserOpen: () => {} },
    chart: { symbol: () => "NASDAQ:AAPL", interval: () => "1D", session: () => "RTH", showChartLink: (...a: unknown[]) => void links.push(a), noteCharts: {}, showTrade: () => {} },
    observeTheme: () => void t.log.push("theme"),
    setThemeSetting: () => {},
  } as unknown as AppHost;
  return createRoot((dispose) => {
    installWindowHosts(windowLabel);
    installReplayHosts(w.tabs as never);
    return { hosts: createAppHosts(host), dispose, tab: w.tab };
  });
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("the window's hosts", () => {
  beforeEach(() => {
    t.log.length = 0;
    links.length = 0;
    t.desktop = true;
  });

  it("the desktop app's main window starts them in this order: what is registered at once, then the mounts and effects", async () => {
    const { dispose } = start("main");
    await settle();
    expect(t.log).toEqual([
      // While App is set up.
      "dialog drag",
      "cloud sync prompts",
      "list full",
      "replay tab",
      "replay sessions",
      "replay settings undo",
      "diagnostics",
      "open requests",
      "journal",
      "notes",
      "listen pick",
      "listen place",
      // Once it is mounted.
      "storage cleanup",
      "onboarding",
      "plugin refresh",
      "plugin prompts",
      "plugin lists",
      "local folders",
      "deep links",
      "ticket NASDAQ:AAPL",
      "shell bus",
      "chart bridge",
      "theme",
      "shortcuts",
      "requests",
      "layout sources",
      "alert leader",
      "alert engine",
      "screen alerts",
      "alert toasts",
      // Loaded on demand.
      "assistant",
      "agent bridge",
    ]);
    dispose();
  });

  it("another window of the app leaves the app-wide hosts to the main one", async () => {
    const { dispose } = start("window-2");
    await settle();
    for (const main of ["onboarding", "plugin prompts", "plugin lists", "local folders", "listen pick", "listen place"]) expect(t.log).not.toContain(main);
    for (const each of ["plugin refresh", "deep links", "shortcuts", "agent bridge", "alert leader"]) expect(t.log).toContain(each);
    dispose();
  });

  it("the web version starts no desktop host, and shows the chart link it was opened on", async () => {
    t.desktop = false;
    vi.stubGlobal("location", { search: "?MSFT" });
    const { dispose } = start("main");
    await settle();
    expect(links).toEqual([[{ symbol: "MSFT" }, false]]);
    for (const desktop of ["onboarding", "plugin refresh", "plugin prompts", "plugin lists", "local folders", "deep links", "agent bridge", "listen pick"]) expect(t.log).not.toContain(desktop);
    for (const each of ["shell bus", "chart bridge", "shortcuts", "requests", "alert leader"]) expect(t.log).toContain(each);
    dispose();
  });

  it("an embedded chart has its page's host, and no alerts nor links", async () => {
    t.desktop = false;
    vi.stubGlobal("location", { search: "?MSFT" });
    const { dispose } = start("main", {});
    await settle();
    expect(links).toEqual([]);
    expect(t.log.slice(-3)).toEqual(["embed watchlist", "embed host", "alert toasts"]);
    expect(t.log).not.toContain("alert leader");
    dispose();
  });

  it("a link the app opens is a chart on a new tab, or a post in the Community panel", () => {
    const { hosts, dispose } = start("main");
    hosts.openLink({ chart: { symbol: "AAPL" } });
    hosts.openLink({ post: "p42" });
    expect(links).toEqual([[{ symbol: "AAPL" }, true]]);
    expect(t.log.slice(-2)).toEqual(["rail community", "post p42"]);
    dispose();
  });

  it("an alert that fires is a popup until it is closed", () => {
    const { hosts, dispose } = start("main");
    t.fire!({ time: 5, alertId: "a1", symbol: "NASDAQ:AAPL", message: "Crossing", sound: "" });
    t.fire!({ time: 5, alertId: "a2", symbol: "NASDAQ:MSFT", message: "Crossing", sound: "" });
    expect(hosts.alertToasts().map((x) => x.id)).toEqual(["5-1", "5-2"]);
    hosts.removeAlertToasts(["5-1"]);
    expect(hosts.alertToasts().map((x) => x.alertId)).toEqual(["a2"]);
    dispose();
  });

  it("a saved replay puts its charts back on the tab, the first one in focus", () => {
    const { tab, dispose } = start("main");
    t.replayStore!.restoreCharts({ charts: [{ uid: "b", symbol: "NYSE:JPM", interval: "5", session: "ETH" }, { uid: "gone", symbol: "NYSE:C", interval: "1", session: "RTH" }] });
    expect(tab().panes.map((p) => [p.symbol, p.interval, p.session])).toEqual([["NASDAQ:AAPL", "1D", "RTH"], ["NYSE:JPM", "5", "ETH"]]);
    expect(tab().activePane).toBe(1);
    dispose();
  });
});
