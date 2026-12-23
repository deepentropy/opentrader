/*
 * A window of past bars (Go to far back) scrolled right until now: the page asked up to now ends it (live bars come
 * again), whatever time its request took and with or without bars in it, and nothing is asked any more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";

const DAY = 86400;
const BAR = 600;
/** The clock (seconds): it moves on while a request is under way. */
const START = vi.hoisted(() => Date.UTC(2026, 10, 20, 18, 0, 0) / 1000);
const clock = vi.hoisted(() => ({ now: START }));
/** The data source: its last bar when the market is closed since, and whether its requests fail. */
const source = vi.hoisted(() => ({ closedAt: Infinity, fails: false, asking: 0, onAsk: null as ((n: number) => void) | null }));
/** Requests of older / newer pages: [beforeSec, spanDays]. */
/** Each time the last price line follows the window: whether the bars are past ones. */
const priceLineUpdates = vi.hoisted(() => [] as boolean[]);
const requests = vi.hoisted(() => [] as [number, number | undefined][]);

vi.mock("../../../../data/server-clock", () => ({
  serverNow: () => clock.now * 1000,
  serverNowSec: () => clock.now,
  serverClockOffset: () => 0,
}));

vi.mock("../../../../data/datafeed", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../../data/datafeed")>();
  return {
    ...real,
    // Two trading days a page, as the 10-second interval.
    historyPageDays: () => 2,
    isIntradayResolution: () => true,
    isSecondResolution: () => false,
    dailyLoadIsWhole: () => false,
    // A bar every ten minutes around the clock, up to the last closed one; the answer takes 50 ms.
    getBarsBefore: vi.fn(async (_s: string, _i: string, beforeSec: number, _session: string, spanDays?: number) => {
      requests.push([beforeSec, spanDays]);
      const span = Math.ceil(((spanDays ?? 2) * 7) / 5) * DAY;
      const rows = [];
      const newest = Math.min(source.closedAt, Math.floor(clock.now / BAR) * BAR - BAR);
      const fails = source.fails;
      for (let t = Math.ceil((beforeSec - span) / BAR) * BAR; t < beforeSec && t <= newest; t += BAR) {
        rows.push({ time: t, open: 10, high: 11, low: 9, close: 10, volume: 1 });
      }
      source.onAsk?.(++source.asking);
      await new Promise((r) => setTimeout(r, 1));
      if (source.onAsk) source.asking--;
      clock.now += 0.05;
      if (fails) throw new Error("offline");
      return rows;
    }),
  };
});

// The chart library is not under test: the series takes no data here.
vi.mock("../../chart-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chart-types")>()),
  setDataForType: () => {},
}));

import { createHistory } from "../history";
import { wakeRetries } from "../../../../data/connection";
import { createBarSlice } from "../bar-slice";
import type { ChartCx } from "../context";
import type { OHLC } from "../../chart-types";

const flush = async (n = 5) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 3));
};

function setup() {
  let range = { from: 0, to: 0 };
  const timeScale = {
    getVisibleLogicalRange: () => range,
    setVisibleLogicalRange: (r: { from: number; to: number }) => { range = { from: r.from, to: r.to }; },
    getVisibleRange: () => null,
    width: () => 1000,
    options: () => ({ minBarSpacing: 0.5, rightOffset: 0 }),
  };
  const noop = () => {};
  const core = {
    props: { symbol: "NASDAQ:AAPL", interval: "10", session: "RTH", active: true, timeZone: "UTC" },
    paneId: 1,
    chartReady: () => 1,
    currentTokens: () => ({ bg: "#000000", styles: {} }),
    historyEnd: { setState: noop, state: () => ({ kind: null }) },
    refreshIndicatorLegend: noop,
    refreshLegend: noop,
    refreshControlBars: noop,
    updateCountdown: () => { priceLineUpdates.push(cx.pastWindowEnd !== null); },
    chart: { timeScale: () => timeScale },
    series: { setData: noop, data: () => [] },
    controller: null,
    activeType: "candle",
    raw: [] as OHLC[],
    allBars: [] as OHLC[],
    rawDaily: [],
    replayActive: false,
    swapping: false,
    crosshairActive: true,
    history: { loading: false },
    nextBars: null as ChartCx["nextBars"],
    dataExtras: () => ({}),
    afterSeriesData: noop,
    updateSessionBreaks: noop,
    renderCompareAll: noop,
    dropFutureSeries: noop,
    withCrosshairParked: (fn: () => void) => fn(),
    setDimmed: noop,
    mainLastIndex: () => null,
    // The chart's data apply (symbol-load.ts), for a load handed its bars: they are set, then framed.
    setReloadTick: () => {
      queueMicrotask(() => {
        const given = cx.nextBars;
        cx.nextBars = null;
        if (!given) return;
        cx.loadBars(given.result.bars as unknown as OHLC[]);
        cx.loadLanded();
        cx.loadApplied();
      });
    },
  };
  const cx = core as unknown as ChartCx;
  createRoot(() => {
    for (const part of [createHistory, createBarSlice]) Object.defineProperties(cx, Object.getOwnPropertyDescriptors(part(cx)));
  });
  /** The view on the chart's last bars (the user scrolled to the right end). */
  const viewAtEnd = () => { range = { from: cx.raw.length - 60, to: cx.raw.length - 1 }; };
  /** The view past the last bar: `after` empty bars, the last loaded one at the left edge. */
  const viewPastEnd = (after = 60) => { range = { from: cx.raw.length - 2, to: cx.raw.length - 2 + after }; };
  return { cx, viewAtEnd, viewPastEnd };
}

describe("a window of past bars reaches now", () => {
  beforeEach(() => {
    requests.length = 0;
    priceLineUpdates.length = 0;
    clock.now = START;
    source.closedAt = Infinity;
    source.fails = false;
    source.asking = 0;
    source.onAsk = null;
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0));
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const newestBar = () => Math.min(source.closedAt, Math.floor(clock.now / BAR) * BAR - BAR);
  const lastBar = (cx: ChartCx) => cx.allBars[cx.allBars.length - 1].time as number;

  /** A chart of the latest bars, then a Go to 30 days back: a window of bars around that date. */
  async function inPastWindow() {
    const { cx, viewAtEnd, viewPastEnd } = setup();
    const latest: OHLC[] = [];
    for (let t = Math.ceil((START - 2 * DAY) / BAR) * BAR; t < START; t += BAR) latest.push({ time: t as OHLC["time"], open: 10, high: 11, low: 9, close: 10 });
    cx.loadBars(latest);
    viewAtEnd();
    await cx.goToTime(START - 30 * DAY, { alignIfVisible: true, driver: true });
    await flush();
    expect(cx.pastWindowEnd).not.toBeNull();
    expect(cx.pastWindowEnd!).toBeLessThan(START - 20 * DAY);
    return { cx, viewAtEnd, viewPastEnd };
  }

  /** The user scrolls right, page after page, until `done`. */
  async function scrollRight(cx: ChartCx, viewAtEnd: () => void, done: () => boolean) {
    for (let i = 0; i < 60 && !done(); i++) {
      viewAtEnd();
      cx.maybeLoadNewer();
      await flush();
    }
    expect(done()).toBe(true);
  }

  /** Pages asked while the user looks at the last bar. */
  async function askedAtRest(cx: ChartCx, viewAtEnd: () => void) {
    viewAtEnd();
    cx.maybeLoadNewer();
    await flush(10);
    const asked = requests.length;
    await flush(40);
    return requests.length - asked;
  }

  it("the page asked up to now ends the window and no further page is asked", async () => {
    const { cx, viewAtEnd } = await inPastWindow();
    await scrollRight(cx, viewAtEnd, () => lastBar(cx) === newestBar());
    const pagesAskedAfterwards = await askedAtRest(cx, viewAtEnd);
    expect({ end: cx.pastWindowEnd, pagesAskedAfterwards }).toEqual({ end: null, pagesAskedAfterwards: 0 });
  });

  it("a last page without bars ends it too (the market closed days ago)", async () => {
    source.closedAt = START - 9 * DAY;
    const { cx, viewAtEnd } = await inPastWindow();
    await scrollRight(cx, viewAtEnd, () => lastBar(cx) === newestBar());
    const pagesAskedAfterwards = await askedAtRest(cx, viewAtEnd);
    expect({ end: cx.pastWindowEnd, pagesAskedAfterwards }).toEqual({ end: null, pagesAskedAfterwards: 0 });
  });

  it("a linked range that ends after now does not page without end either", async () => {
    source.closedAt = START - 9 * DAY;
    const { cx } = await inPastWindow();
    const before = lastBar(cx);
    await cx.goToRange(before - DAY, before + 5 * DAY);
    await flush();
    await cx.goToRange(lastBar(cx) - DAY, START + DAY);
    await flush();
    expect(cx.pastWindowEnd).toBeNull();
    const asked = requests.length;
    await flush(40);
    expect(requests.length).toBe(asked);
  });

  it("the page that reaches now is asked when the view gets there, up to that moment", async () => {
    const { cx, viewAtEnd } = await inPastWindow();
    const page = 4 * DAY; // historyPageDays 2, weekends counted in
    await scrollRight(cx, viewAtEnd, () => cx.pastWindowEnd !== null && cx.pastWindowEnd + page >= clock.now);
    // The user stays there for an hour, then scrolls to the end: the bars of that hour are there.
    clock.now += 3600;
    await scrollRight(cx, viewAtEnd, () => cx.pastWindowEnd === null);
    expect(lastBar(cx)).toBe(newestBar());
  });

  it("a page that failed is asked again on the next scroll", async () => {
    const { cx, viewAtEnd } = await inPastWindow();
    await scrollRight(cx, viewAtEnd, () => cx.pastWindowEnd !== null && cx.pastWindowEnd > START - 15 * DAY);
    source.fails = true;
    await scrollRight(cx, viewAtEnd, () => requests.length > 0 && !cx.loadingMore);
    expect(await askedAtRest(cx, viewAtEnd)).toBe(0);
    source.fails = false;
    await scrollRight(cx, viewAtEnd, () => cx.pastWindowEnd === null);
    expect(lastBar(cx)).toBe(newestBar());
  });

  it("a page shorter than the empty bars in view is followed by the next one, one at a time", async () => {
    const { cx, viewPastEnd } = await inPastWindow();
    viewPastEnd(100_000);
    let most = 0;
    source.onAsk = (n) => { most = Math.max(most, n); };
    cx.maybeLoadNewer();
    await flush(60);
    expect(cx.pastWindowEnd).toBeNull();
    expect(lastBar(cx)).toBe(newestBar());
    // The page read ahead beside the one landing at most.
    expect(most).toBeLessThanOrEqual(1);
    expect(priceLineUpdates[0]).toBe(true);
    expect(priceLineUpdates[priceLineUpdates.length - 1]).toBe(false);
  });

  it("a failed page is asked again after a wait while the view stays at the end", async () => {
    const { cx, viewPastEnd } = await inPastWindow();
    viewPastEnd(100_000);
    source.fails = true;
    cx.maybeLoadNewer();
    await flush(20);
    // The page read ahead before the failure may land; then one try, no loop.
    const asked = requests.length;
    await flush(40);
    expect(requests.length).toBe(asked);
    source.fails = false;
    wakeRetries();
    await flush(60);
    expect(cx.pastWindowEnd).toBeNull();
    expect(lastBar(cx)).toBe(newestBar());
  });

  it("a page of the series before a reload or a symbol switch changes nothing", async () => {
    const { cx, viewAtEnd } = await inPastWindow();
    await scrollRight(cx, viewAtEnd, () => cx.pastWindowEnd !== null && cx.pastWindowEnd + 4 * DAY >= clock.now);
    viewAtEnd();
    cx.maybeLoadNewer();
    // As symbol-load.ts and the data reload: another generation, then the latest bars land.
    cx.fetchGen++;
    const latest: OHLC[] = [{ time: (START - BAR) as OHLC["time"], open: 20, high: 20, low: 20, close: 20 }];
    cx.loadBars(latest);
    cx.loadLanded();
    cx.loadApplied();
    const asked = requests.length;
    await flush(20);
    expect(cx.allBars).toHaveLength(1);
    expect(cx.pastWindowEnd).toBeNull();
    expect(requests.length).toBe(asked);
  });
});
