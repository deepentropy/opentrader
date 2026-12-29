import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaneChart, TabChart } from "../tabs";
import type { UndoEntry } from "../undo-history";

const emitted: [string, unknown][] = [];
const recents: [string, string][] = [];
let compareTarget: { tabId: string; paneIndex: number; id: string } | null = null;
vi.mock("../../../data/app-events", () => ({ emitAppEvent: (name: string, detail: unknown) => void emitted.push([name, detail]) }));
vi.mock("../../../data/recent-symbols", () => ({ recordRecentSymbol: (kind: string, s: string) => void recents.push([kind, s]) }));
vi.mock("../../../data/datafeed", () => ({
  isAdjusted: () => false,
  setAdjusted: () => {},
  // Ticks are not served.
  isChartableResolution: (id: string) => !id.endsWith("T"),
  isEconomicSymbol: () => false,
  isFullSymbol: (s: string) => s.includes(":"),
  symbolServesResolution: () => true,
  tickCount: () => undefined,
  toFullSymbol: (s: string) => Promise.resolve(`NASDAQ:${s.toUpperCase()}`),
}));
vi.mock("../../../data/chart-timezone", () => ({ timezone: () => ({ label: "Exchange", iana: "America/New_York" }), setTimezone: () => {} }));
vi.mock("../../../data/session", () => ({ displayTimeZone: (_label: string, fallback: string) => fallback }));
vi.mock("../../../data/trade-journal-calc", () => ({ chartFrame: (r: { entryTime: number; exitTime: number }) => ({ from: r.entryTime, to: r.exitTime }) }));
vi.mock("../../chart/active-chart", () => ({ activeChartProbe: () => null }));
vi.mock("../../chart/chart-types", () => ({ chartTypeAllowed: () => true, rememberSingleValueType: () => {} }));
vi.mock("../../chart/indicators/registry", () => ({ getIndicatorEntry: () => undefined, loadIndicatorLibrary: () => Promise.resolve() }));
vi.mock("../../header/chart-settings", () => ({}));
vi.mock("../app-dialogs", () => ({
  compareTarget: () => compareTarget,
  setCompareTarget: (t: typeof compareTarget) => void (compareTarget = t),
  setSymbolDialogOpen: () => {},
  openSymbolSearch: () => {},
  setIndicatorsDialogOpen: () => {},
  setIndicatorsParent: () => {},
  setIntervalDialog: () => {},
}));

const { createChartTools } = await import("../pane-changes");

const pane = (id: string, linkGroup = 0) => ({ id, symbol: "NASDAQ:AAPL", interval: "1D", chartType: "candles", session: "RTH", linkGroup }) as unknown as PaneChart;

/** A window with one tab of three charts, the first in focus; the third is in another sync group. */
function setup(sync = { symbol: false, interval: false }) {
  let tab = { id: "t1", layout: "3h", isChart: true, activePane: 0, panes: [pane("a"), pane("b"), pane("c", 1)] } as unknown as TabChart;
  const patchPanes = (which: (p: PaneChart, i: number) => boolean, patch: Partial<PaneChart>) => {
    tab = { ...tab, panes: tab.panes.map((p, i) => (which(p, i) ? { ...p, ...patch } : p)) };
  };
  const steps: UndoEntry[] = [];
  const links: [string, string][] = [];
  const compares: unknown[][] = [];
  const chart = createChartTools({
    tabs: {
      tabs: () => [tab],
      activeTab: () => tab,
      tabById: () => new Map([[tab.id, tab]]),
      activePaneState: () => tab.panes[tab.activePane],
      patchActive: (patch: Partial<TabChart>) => void (tab = { ...tab, ...patch }),
      patchActivePane: (patch: Partial<PaneChart>) => patchPanes((_p, i) => i === tab.activePane, patch),
      patchAllPanes: (patch: Partial<PaneChart>) => patchPanes(() => true, patch),
      patchSyncGroupPanes: (patch: Partial<PaneChart>) => patchPanes((p) => p.linkGroup === tab.panes[tab.activePane].linkGroup, patch),
      layoutSync: () => sync,
      activateTab: () => {},
      newTab: () => {},
    } as never,
    undo: { record: (e) => void steps.push(e) },
    edits: { addIndicator: () => undefined, patchStudyInputs: () => {}, patchCompare: (...a: unknown[]) => void compares.push(a) } as never,
    broadcastLink: (field, value) => void links.push([field, value]),
  });
  return { chart, steps, links, compares, panes: () => tab.panes };
}

describe("a change of the chart in focus", () => {
  beforeEach(() => {
    emitted.length = 0;
    recents.length = 0;
    compareTarget = null;
  });

  it("an interval goes to the focused chart, is one undo step and reaches the linked tabs", () => {
    const { chart, steps, links, panes } = setup();
    chart.setInterval("60");
    expect(panes().map((p) => p.interval)).toEqual(["60", "1D", "1D"]);
    expect(steps).toMatchObject([{ kind: "pane-fields", tabId: "t1", before: { a: { interval: "1D" } }, after: { a: { interval: "60" } }, label: "change resolution" }]);
    expect(links).toEqual([["interval", "60"]]);
  });

  it("an interval the data cannot serve changes nothing", () => {
    const { chart, steps, links, panes } = setup();
    chart.setInterval("100T");
    expect(panes().map((p) => p.interval)).toEqual(["1D", "1D", "1D"]);
    expect(steps).toEqual([]);
    expect(links).toEqual([]);
  });

  it("with Sync in layout on, a symbol goes to the charts of the focused chart's group, in one step", () => {
    const { chart, steps, panes } = setup({ symbol: true, interval: false });
    chart.setSymbol("NASDAQ:MSFT");
    expect(panes().map((p) => p.symbol)).toEqual(["NASDAQ:MSFT", "NASDAQ:MSFT", "NASDAQ:AAPL"]);
    expect(Object.keys((steps[0] as { after: object }).after)).toEqual(["a", "b"]);
  });

  it("the symbol already shown is no undo step, but is still sent to the linked tabs", () => {
    const { chart, steps, links } = setup();
    chart.setSymbol("NASDAQ:AAPL");
    expect(steps).toEqual([]);
    expect(links).toEqual([["symbol", "NASDAQ:AAPL"]]);
  });

  it("a chart type is the focused chart's alone and is not linked", () => {
    const { chart, steps, links, panes } = setup({ symbol: true, interval: true });
    chart.setChartType("line" as never);
    expect(panes().map((p) => p.chartType)).toEqual(["line", "candles", "candles"]);
    expect(steps).toMatchObject([{ label: "change series style" }]);
    expect(links).toEqual([]);
  });
});

describe("a picked symbol", () => {
  beforeEach(() => {
    recents.length = 0;
    compareTarget = null;
  });

  it("becomes the chart's symbol and a recent search; a bare ticker takes its listing first", async () => {
    const { chart, panes } = setup();
    chart.onSymbolPicked("nyse:ibm");
    expect(panes()[0].symbol).toBe("NYSE:IBM");
    chart.onSymbolPicked("nvda");
    await Promise.resolve();
    expect(panes()[0].symbol).toBe("NASDAQ:NVDA");
    expect(recents).toEqual([["search", "NYSE:IBM"], ["search", "NASDAQ:NVDA"]]);
  });

  it("replaces the compared symbol the search was opened for, once", () => {
    const { chart, compares, panes } = setup();
    compareTarget = { tabId: "t1", paneIndex: 1, id: "cmp-1" };
    chart.onSymbolPicked("NASDAQ:QQQ");
    expect(compares).toEqual([["t1", 1, "cmp-1", { symbol: "NASDAQ:QQQ" }]]);
    expect(panes()[0].symbol).toBe("NASDAQ:AAPL");
    expect(recents).toEqual([["compare", "NASDAQ:QQQ"]]);
    expect(compareTarget).toBeNull();
  });

  it("a symbol opened from outside the chart counts as a searched one", () => {
    const { chart, panes } = setup();
    chart.openSymbol("NYSE:JPM");
    expect(panes()[0].symbol).toBe("NYSE:JPM");
    expect(recents).toEqual([["search", "NYSE:JPM"]]);
  });
});

describe("a journal trade shown", () => {
  beforeEach(() => void (emitted.length = 0));

  it("goes to every chart of the tab as one step, and each chart frames it; the wait is the focused chart's", () => {
    const { chart, steps, links, panes } = setup();
    const onFramed = () => {};
    chart.showTrade({ symbol: "NYSE:JPM", interval: "15", entryTime: 100, exitTime: 200, replayAt: 100, onFramed });
    expect(panes().map((p) => p.symbol)).toEqual(["NYSE:JPM", "NYSE:JPM", "NYSE:JPM"]);
    expect(panes().map((p) => p.interval)).toEqual(["15", "1D", "1D"]);
    expect(steps.map((s) => s.label)).toEqual(["change symbol", "change resolution"]);
    expect(links).toEqual([["symbol", "NYSE:JPM"], ["interval", "15"]]);
    expect(emitted).toEqual([
      ["chart-show-range", { from: 100, to: 200, paneIndex: 0, series: "NYSE:JPM|15", replayAt: 100, done: onFramed }],
      ["chart-show-range", { from: 100, to: 200, paneIndex: 1, series: "NYSE:JPM|1D" }],
      ["chart-show-range", { from: 100, to: 200, paneIndex: 2, series: "NYSE:JPM|1D" }],
    ]);
  });
});
