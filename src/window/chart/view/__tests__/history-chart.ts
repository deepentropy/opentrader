/*
 * A chart for the tests of the history part (history.ts): its bars, its bar slice and its context are the real ones,
 * the data source, the sync buses and the chart library are fakes. A test file that imports it gets its mocks.
 */
import { vi } from "vitest";

/** What the fakes record and what the tests set on them. */
const fake = vi.hoisted(() => ({
  /** Pages asked of the data source: the time they end at and their trading days. */
  requests: [] as { before: number; days: number | undefined }[],
  /** The data source: its oldest bar, the time a request takes (ms), whether a daily load is the whole history. */
  source: { oldest: -Infinity, delay: 50, dailyWhole: false },
  /** Ranges sent to the panes of the layout, and to the linked tabs. */
  sent: [] as { from: number; to: number; future?: number; sourceId: number }[],
  linked: [] as { from: number; to: number; future: number }[],
  layoutSync: (): { dateRange: boolean } => ({ dateRange: false }),
  activeLink: (): { channels: { dateRange: boolean } } | null => null,
}));

// The stores write their first state when loaded (their effects run): no page here, a storage in memory.
vi.hoisted(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  });
});

// The browser build: effects run.
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/solid.js" as string));

vi.mock("../../../../data/server-clock", () => ({
  serverNow: () => Date.now(),
  serverNowSec: () => Date.now() / 1000,
  serverClockOffset: () => 0,
}));

vi.mock("../../../../data/datafeed", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../data/datafeed")>()),
  // Two trading days a page.
  historyPageDays: () => 2,
  isSecondResolution: () => false,
  dailyLoadIsWhole: () => fake.source.dailyWhole,
  // A bar every ten minutes around the clock, from the source's oldest one to now.
  getBarsBefore: async (_s: string, _i: string, beforeSec: number, _session: string, spanDays?: number) => {
    fake.requests.push({ before: beforeSec, days: spanDays });
    const span = Math.ceil(((spanDays ?? 2) * 7) / 5) * 86400;
    const rows = [];
    const first = Math.max(fake.source.oldest, beforeSec - span);
    for (let t = Math.ceil(first / 600) * 600; t < beforeSec && t < Date.now() / 1000; t += 600) {
      rows.push({ time: t, open: 10, high: 11, low: 9, close: 10, volume: 1 });
    }
    await new Promise((r) => setTimeout(r, fake.source.delay));
    return rows;
  },
}));

vi.mock("../../layout-sync", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../layout-sync")>()),
  layoutSync: () => fake.layoutSync(),
}));

vi.mock("../../../../data/tab-link-bus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../data/tab-link-bus")>()),
  activeLink: () => fake.activeLink(),
  postLinkRange: (from: number, to: number, future = 0) => void fake.linked.push({ from, to, future }),
}));

vi.mock("../../../../data/app-events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../data/app-events")>()),
  emitAppEvent: (type: string, detail: (typeof fake.sent)[number]) => {
    if (type === "chart-sync-range") fake.sent.push(detail);
  },
}));

import { createRoot, createSignal } from "solid-js";
import type { IChartApi } from "lightweight-charts";
import { createHistory } from "../history";
import { createBarSlice } from "../bar-slice";
import { trackPendingRange } from "../../pending-range";
import { paneReads, type ChartCx } from "../context";
import type { OHLC } from "../../chart-types";

export const DAY = 86400;
export const BAR = 600;
/** Friday 20/11/2026 18:00 UTC; the clock (faked) goes on from there. */
export const START = Date.UTC(2026, 10, 20, 18, 0, 0) / 1000;
/** The first of the latest bars: two days of ten-minute bars are loaded (288 bars). */
export const FIRST = START - 2 * DAY;
/** Time of the latest bars' bar `i`. */
export const time = (i: number) => FIRST + i * BAR;

export type Range = { from: number; to: number };
export const { requests, source, sent, linked } = fake;

const [layoutDateRange, setLayoutSync] = createSignal({ dateRange: false });
const [link, setLink] = createSignal<{ channels: { dateRange: boolean } } | null>(null);
fake.layoutSync = layoutDateRange;
fake.activeLink = link;
/** The layout's "Date range" sync, as the tab's toggles are handed (a new object at every tab update). */
export const setDateRangeSync = (on: boolean) => setLayoutSync({ dateRange: on });
/** The Date range channel of the tab's link group (null: the tab is not linked). */
export const setLinkDateRange = (on: boolean | null) => setLink(on === null ? null : { channels: { dateRange: on } });

export const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Before each test: the faked clock and page, the fakes as at the start. */
export function startClock() {
  vi.useFakeTimers({ now: START * 1000 });
  requests.length = 0;
  sent.length = 0;
  linked.length = 0;
  Object.assign(source, { oldest: -Infinity, delay: 50, dailyWhole: false });
  setDateRangeSync(false);
  setLinkDateRange(null);
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.spyOn(console, "log").mockImplementation(() => {});
}
/** After each test: its charts are closed. */
export function stopClock() {
  for (const close of open.splice(0)) close();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

/** Two days of ten-minute bars up to `now`: the latest bars. */
export function latestBars(now = Date.now() / 1000): OHLC[] {
  const out: OHLC[] = [];
  for (let t = Math.ceil((now - 2 * DAY) / BAR) * BAR; t < now; t += BAR) out.push({ time: t as OHLC["time"], open: 10, high: 11, low: 9, close: 10 });
  return out;
}

/** Daily bars: `count` days in a row, bar `i` at `dayTime(i)`. */
export const dayTime = (i: number) => START - 18 * 3600 - (100 - i) * DAY;
export function dailyBars(count = 60): OHLC[] {
  return Array.from({ length: count }, (_, i) => ({ time: dayTime(i) as OHLC["time"], open: 10, high: 11, low: 9, close: 10 }));
}

/**
 * The chart library's time scale: a range asked for is drawn on the next frame (the last one asked wins) and told
 * then; new data keeps the distance of the view to the last bar.
 */
function fakeLibrary(bars: () => OHLC[], onRangeChange: () => void) {
  let drawn: Range | null = null;
  let count = 0;
  let asked: Range | null = null;
  const asks: Range[] = [];
  const timeScale = {
    getVisibleLogicalRange: () => drawn,
    setVisibleLogicalRange: (r: Range) => {
      asks.push({ ...r });
      const waiting = asked !== null;
      asked = { ...r };
      if (waiting) return;
      requestAnimationFrame(() => {
        drawn = asked;
        asked = null;
        onRangeChange();
      });
    },
    getVisibleRange: () => {
      const all = bars();
      if (!drawn || all.length === 0) return null;
      const i = Math.max(0, Math.ceil(drawn.from));
      const l = Math.min(all.length - 1, Math.floor(drawn.to));
      return i <= l ? { from: all[i].time, to: all[l].time } : null;
    },
    width: () => 1000,
    options: () => ({ minBarSpacing: 0.5, rightOffset: 5 }),
  };
  const setData = () => {
    const n = bars().length;
    if (drawn) drawn = { from: drawn.from + n - count, to: drawn.to + n - count };
    count = n;
  };
  const chart = { timeScale: () => timeScale } as unknown as IChartApi;
  trackPendingRange(chart);
  return { chart, asks, setData, drawn: () => drawn, show: (r: Range) => { drawn = { ...r }; } };
}

/** The charts of the test under way (closed by stopClock). */
const open: (() => void)[] = [];

/** A chart of the history part: no bars until `load`. */
export function chartOf(opts: { interval?: string; active?: boolean } = {}) {
  const [active, setActive] = createSignal(opts.active ?? true);
  const lib = fakeLibrary(() => cx.raw, () => onRange());
  const noop = () => {};
  const dimmed: boolean[] = [];
  const props = {
    symbol: "NASDAQ:AAPL",
    interval: opts.interval ?? "10",
    session: "RTH" as const,
    timeZone: "UTC",
    get active() {
      return active();
    },
  };
  const core = {
    props,
    ...paneReads(props as ChartCx["props"]),
    paneId: 1,
    chartReady: () => 1,
    hidden: () => false,
    currentTokens: () => ({ bg: "#000000", styles: {} }),
    historyEnd: { setState: noop, state: () => ({ kind: null }) },
    refreshIndicatorLegend: noop,
    refreshLegend: noop,
    refreshControlBars: noop,
    updateCountdown: noop,
    chart: lib.chart,
    series: { setData: noop, data: () => [] },
    controller: null,
    activeType: "candle",
    raw: [] as OHLC[],
    allBars: [] as OHLC[],
    rawDaily: [] as OHLC[],
    replayActive: false,
    swapping: false,
    crosshairActive: true,
    history: { loading: false },
    nextBars: null as ChartCx["nextBars"],
    setSeriesData: () => lib.setData(),
    updateSessionBreaks: noop,
    renderCompareAll: noop,
    dropFutureSeries: noop,
    withCrosshairParked: (fn: () => void) => fn(),
    setDimmed: (on: boolean) => void dimmed.push(on),
    mainLastIndex: () => null,
    // The chart's data apply (symbol-load.ts): the bars handed to it, else the latest ones; set, then framed.
    setReloadTick: () => {
      core.history.loading = true;
      queueMicrotask(() => {
        core.history.loading = false;
        const given = cx.nextBars;
        cx.nextBars = null;
        cx.loadBars(given ? (given.result.bars as unknown as OHLC[]) : latestBars());
        cx.loadLanded();
        lib.setData();
        cx.loadApplied();
      });
    },
  };
  const cx = core as unknown as ChartCx;
  const dispose = createRoot((d) => {
    for (const part of [createHistory, createBarSlice]) Object.defineProperties(cx, Object.getOwnPropertyDescriptors(part(cx)));
    return d;
  });
  open.push(dispose);
  // As ChartView's range change handler: a view set by an inbound sync is not paged, nor sent on.
  const onRange = () => {
    if (cx.syncGuard) return;
    cx.followSlice();
    cx.maybeLoadOlder();
    cx.broadcastRange(false);
  };
  return {
    cx,
    dispose,
    setActive,
    /** Every range the chart was asked to show, in order. */
    asks: lib.asks,
    /** The chart's dim, each time it was set. */
    dimmed,
    drawn: lib.drawn,
    /** The view as the user left it (no range change told). */
    show: lib.show,
    /** A load: the latest bars at the start of the test (or `bars`), the view on the last 120 of them. Daily bars are
     *  the daily family's. */
    load: (bars: OHLC[] = latestBars(START), daily = false) => {
      cx.loadBars(bars);
      if (daily) {
        cx.rawDaily = bars as unknown as ChartCx["rawDaily"];
        cx.historyExhausted = source.dailyWhole;
      }
      lib.setData();
      lib.show({ from: bars.length - 120.5, to: bars.length - 0.5 });
    },
  };
}
export type Chart = ReturnType<typeof chartOf>;
