/*
 * A window of past bars (Go to far back) scrolled right until now: the newer pages come one after the other until the
 * page asked up to now ends it (live bars come again), whatever the order of the pages, the wheel, the frames and the
 * refreshes, and nothing is asked any more.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";

const DAY = 86400;
const BAR = 600;
/** Friday 20/11/2026 18:00 UTC; the clock (faked) goes on from there. */
const START = Date.UTC(2026, 10, 20, 18, 0, 0) / 1000;
/** Requests of older / newer pages: the time they end at. */
const requests = vi.hoisted(() => [] as number[]);
/** The data source: its last bar when the market is closed since, whether its requests fail, their time (ms), and the
 *  requests under way (`most`: at once). */
const source = vi.hoisted(() => ({ closedAt: Infinity, fails: (): boolean => false, delay: (): number => 50, asking: 0, most: 0 }));
/** The chart library's side of a data change (set by the chart of the test). */
const library = vi.hoisted(() => ({ setData: () => {} }));
/** Each time the last price line follows the window: whether the bars are past ones. */
const priceLineUpdates = vi.hoisted(() => [] as boolean[]);

vi.mock("../../../../data/server-clock", () => ({
  serverNow: () => Date.now(),
  serverNowSec: () => Date.now() / 1000,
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
    // A bar every ten minutes around the clock, up to the last closed one.
    getBarsBefore: vi.fn(async (_s: string, _i: string, beforeSec: number, _session: string, spanDays?: number) => {
      requests.push(beforeSec);
      const span = Math.ceil(((spanDays ?? 2) * 7) / 5) * DAY;
      const rows = [];
      const newest = newestBar();
      const fails = source.fails();
      for (let t = Math.ceil((beforeSec - span) / BAR) * BAR; t < beforeSec && t <= newest; t += BAR) {
        rows.push({ time: t, open: 10, high: 11, low: 9, close: 10, volume: 1 });
      }
      source.most = Math.max(source.most, ++source.asking);
      await new Promise((r) => setTimeout(r, source.delay()));
      source.asking--;
      if (fails) throw new Error("offline");
      return rows;
    }),
  };
});

vi.mock("../../chart-types", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chart-types")>()),
  setDataForType: () => library.setData(),
}));

import type { IChartApi } from "lightweight-charts";
import { createHistory } from "../history";
import { wakeRetries } from "../../../../data/connection";
import { createBarSlice } from "../bar-slice";
import { trackPendingRange } from "../../pending-range";
import type { ChartCx } from "../context";
import type { OHLC } from "../../chart-types";

/** The newest bar the source has. */
function newestBar(): number {
  return Math.min(source.closedAt, Math.floor(Date.now() / 1000 / BAR) * BAR - BAR);
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
type Range = { from: number; to: number };

/**
 * The chart library's time scale, as measured on it: a range asked for is drawn on the next frame, the last one asked
 * wins; at least two bars stay in view (the limits of a scroll); new data keeps the distance of the view to the last
 * bar, at once; a change of the drawn range is told, and only a change.
 */
function fakeLibrary(count: () => number, onRangeChange: () => void) {
  let base = -1;
  let offset = 0;
  let span = 120;
  let asked: Range | null = null;
  let frame = false;
  let told = "";
  const drawn = (): Range => ({ from: base + offset - span, to: base + offset });
  const clamp = () => { offset = Math.max(1 - base, Math.min(span - 1, offset)); };
  const tell = () => {
    const key = JSON.stringify(drawn());
    if (key === told) return;
    told = key;
    onRangeChange();
  };
  const timeScale = {
    getVisibleLogicalRange: () => (base < 0 ? null : drawn()),
    setVisibleLogicalRange: (r: Range) => {
      asked = { ...r };
      if (frame) return;
      frame = true;
      requestAnimationFrame(() => {
        frame = false;
        const a = asked!;
        asked = null;
        span = a.to - a.from;
        offset = a.to - base;
        clamp();
        tell();
      });
    },
    getVisibleRange: () => null,
    width: () => 1000,
    options: () => ({ minBarSpacing: 0.5, rightOffset: 0 }),
  };
  library.setData = () => {
    base = count() - 1;
    clamp();
    tell();
  };
  const chart = { timeScale: () => timeScale } as unknown as IChartApi;
  trackPendingRange(chart);
  return { chart, timeScale };
}

function setup() {
  let onRange = () => {};
  const lib = fakeLibrary(() => cx.raw.length, () => onRange());
  const noop = () => {};
  let hidden = false;
  const core = {
    props: { symbol: "NASDAQ:AAPL", interval: "10", session: "RTH", active: true, timeZone: "UTC" },
    paneId: 1,
    chartReady: () => 1,
    hidden: () => hidden,
    currentTokens: () => ({ bg: "#000000", styles: {} }),
    historyEnd: { setState: noop, state: () => ({ kind: null }) },
    refreshIndicatorLegend: noop,
    refreshLegend: noop,
    refreshControlBars: noop,
    updateCountdown: () => { priceLineUpdates.push(cx.pastWindowEnd !== null); },
    chart: lib.chart,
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
    // The chart's data apply (symbol-load.ts): the bars handed to it, else the latest ones; set, then framed.
    setReloadTick: () => {
      core.history.loading = true;
      queueMicrotask(() => {
        core.history.loading = false;
        const given = cx.nextBars;
        cx.nextBars = null;
        cx.loadBars(given ? (given.result.bars as unknown as OHLC[]) : latestBars());
        cx.loadLanded();
        library.setData();
        cx.loadApplied();
      });
    },
  };
  const cx = core as unknown as ChartCx;
  const dispose = createRoot((d) => {
    for (const part of [createHistory, createBarSlice]) Object.defineProperties(cx, Object.getOwnPropertyDescriptors(part(cx)));
    return d;
  });
  // As ChartView's range change handler.
  onRange = () => {
    cx.followSlice();
    cx.maybeLoadOlder();
  };
  const ts = lib.timeScale;
  return {
    cx,
    dispose,
    drawn: () => ts.getVisibleLogicalRange()!,
    /** A turn of the wheel by `bars` (pointer.ts: from the drawn view). */
    wheel: (bars: number) => {
      const r = ts.getVisibleLogicalRange()!;
      ts.setVisibleLogicalRange({ from: r.from + bars, to: r.to + bars });
    },
    /** The view past the last bar: `after` empty bars. */
    pastEnd: (after = 60) => ts.setVisibleLogicalRange({ from: cx.raw.length - 2, to: cx.raw.length - 2 + after }),
    /** The series is given its bars again (an appearance change, a live refresh), the view put back. */
    refresh: () => {
      const r = ts.getVisibleLogicalRange()!;
      library.setData();
      ts.setVisibleLogicalRange(r);
    },
    setHidden: (h: boolean) => { hidden = h; },
  };
}
type Chart = ReturnType<typeof setup>;

function latestBars(): OHLC[] {
  const out: OHLC[] = [];
  for (let t = Math.ceil((Date.now() / 1000 - 2 * DAY) / BAR) * BAR; t < Date.now() / 1000; t += BAR) out.push({ time: t as OHLC["time"], open: 10, high: 11, low: 9, close: 10 });
  return out;
}
/** Every loaded bar follows the one before. */
const withoutHole = (cx: ChartCx) => cx.allBars.every((b, i, all) => i === 0 || (b.time as number) - (all[i - 1].time as number) === BAR);
const lastBar = (cx: ChartCx) => cx.allBars[cx.allBars.length - 1].time as number;

/** A chart of the latest bars, then a Go to 30 days back: a window of bars around that date. */
async function inPastWindow(): Promise<Chart> {
  const c = setup();
  c.cx.loadBars(latestBars());
  library.setData();
  await pass(50);
  void c.cx.goToTime(START - 30 * DAY, { alignIfVisible: true, driver: true });
  await pass(1000);
  expect(c.cx.pastWindowEnd).not.toBeNull();
  expect(c.cx.pastWindowEnd!).toBeLessThan(START - 20 * DAY);
  return c;
}

/** The user turns the wheel to the right until `done`. */
async function scrollRight(c: Chart, done: () => boolean, turns = 2000) {
  for (let i = 0; i < turns && !done(); i++) {
    c.wheel(90);
    await pass(50);
  }
  expect(done()).toBe(true);
}

/** Pages asked from now on while the user does nothing. */
async function askedAtRest() {
  await pass(2000);
  const asked = requests.length;
  await pass(60_000);
  return requests.length - asked;
}

beforeEach(() => {
  vi.useFakeTimers({ now: START * 1000 });
  requests.length = 0;
  priceLineUpdates.length = 0;
  Object.assign(source, { closedAt: Infinity, fails: () => false, delay: () => 50, asking: 0, most: 0 });
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 16));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a window of past bars reaches now", () => {
  it("the page asked up to now ends the window and no further page is asked", async () => {
    const c = await inPastWindow();
    await scrollRight(c, () => c.cx.pastWindowEnd === null);
    expect(lastBar(c.cx)).toBe(newestBar());
    expect(await askedAtRest()).toBe(0);
    expect(priceLineUpdates[0]).toBe(true);
    expect(priceLineUpdates[priceLineUpdates.length - 1]).toBe(false);
    c.dispose();
  });

  it("a last page without bars ends it too (the market closed days ago)", async () => {
    source.closedAt = START - 9 * DAY;
    const c = await inPastWindow();
    await scrollRight(c, () => c.cx.pastWindowEnd === null);
    expect(lastBar(c.cx)).toBe(newestBar());
    expect(await askedAtRest()).toBe(0);
    c.dispose();
  });

  it("a linked range that ends after now does not page without end either", async () => {
    source.closedAt = START - 9 * DAY;
    const c = await inPastWindow();
    const before = lastBar(c.cx);
    void c.cx.goToRange(before - DAY, before + 5 * DAY);
    await pass(3000);
    void c.cx.goToRange(lastBar(c.cx) - DAY, START + DAY);
    await pass(3000);
    expect(c.cx.pastWindowEnd).toBeNull();
    expect(await askedAtRest()).toBe(0);
    c.dispose();
  });

  it("the page that reaches now is asked when the view gets there, up to that moment", async () => {
    const c = await inPastWindow();
    const page = 4 * DAY; // historyPageDays 2, weekends counted in
    await scrollRight(c, () => c.cx.pastWindowEnd! + page >= Date.now() / 1000);
    // The user goes back a little and stays there for an hour, then scrolls to the end: that hour's bars are there.
    c.wheel(-300);
    await pass(3_600_000);
    await scrollRight(c, () => c.cx.pastWindowEnd === null);
    expect(lastBar(c.cx)).toBe(newestBar());
    c.dispose();
  });

  it("a wheel turn in the frame a page lands in, at the chart's right limit: the next page is asked all the same", async () => {
    const c = await inPastWindow();
    c.pastEnd();
    await pass(16);
    const end = c.cx.pastWindowEnd;
    // The page lands; the wheel turns before the view it put back is drawn: the chart stays at its limit.
    while (c.cx.pastWindowEnd === end) await pass(1);
    c.wheel(200);
    await pass(40);
    expect(c.drawn().to).toBeGreaterThan(c.cx.raw.length);
    // Nothing moves any more: the pages go on until bars fill the view.
    await pass(5000);
    expect(c.cx.pastWindowEnd === null || c.drawn().to < c.cx.raw.length - 12).toBe(true);
    c.dispose();
  });

  it("a failed page is asked again after a wait, without a loop", async () => {
    const c = await inPastWindow();
    source.fails = () => true;
    c.pastEnd(100_000);
    await pass(300);
    const asked = requests.length;
    await pass(500);
    expect(requests.length).toBe(asked);
    // Waits of 1, 2, 4, 8 then 15 seconds.
    await pass(60_000);
    expect(requests.length - asked).toBeLessThanOrEqual(8);
    source.fails = () => false;
    wakeRetries();
    await pass(5000);
    expect(c.cx.pastWindowEnd).toBeNull();
    expect(lastBar(c.cx)).toBe(newestBar());
    c.dispose();
  });

  it("a page of the series before a reload or a symbol switch changes nothing", async () => {
    const c = await inPastWindow();
    source.delay = () => 500;
    c.pastEnd();
    await pass(200);
    expect(source.asking).toBeGreaterThan(0);
    c.cx.returnToLive();
    await pass(20);
    const latest = lastBar(c.cx);
    await pass(3000);
    expect(c.cx.pastWindowEnd).toBeNull();
    expect(lastBar(c.cx)).toBe(latest);
    expect(withoutHole(c.cx)).toBe(true);
    expect(await askedAtRest()).toBe(0);
    c.dispose();
  });

  it("a chart in a hidden tab asks nothing, and goes on once shown", async () => {
    const c = await inPastWindow();
    c.setHidden(true);
    c.pastEnd(100_000);
    await pass(1000);
    expect(await askedAtRest()).toBe(0);
    c.setHidden(false);
    await pass(5000);
    expect(c.cx.pastWindowEnd).toBeNull();
    c.dispose();
  });

  it("a closed chart asks nothing", async () => {
    const c = await inPastWindow();
    c.pastEnd(100_000);
    c.dispose();
    expect(await askedAtRest()).toBe(0);
  });
});

/** Numbers of [0, 1) from a seed (mulberry32): a failing run can be run again. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("a window of past bars, pages, wheel and refreshes in any order", () => {
  it.each(Array.from({ length: 150 }, (_, i) => i + 1))("run %i: never stuck, no request loop, the present at the end", async (seed) => {
    const rnd = random(seed);
    const between = (a: number, b: number) => a + Math.floor(rnd() * (b - a + 1));
    source.delay = () => between(1, 700);
    let failing = 0;
    source.fails = () => rnd() < failing;
    const c = await inPastWindow();
    await pass(1500); // slow first pages
    source.most = source.asking;
    failing = seed % 3 === 0 ? 0.3 : 0;

    const act = () => {
      const x = rnd();
      if (x < 0.75) c.wheel(between(20, 400));
      else if (x < 0.83) c.wheel(-between(20, 300));
      else if (x < 0.95) c.refresh();
      else if (x < 0.98) c.setHidden(true);
      else void c.cx.goToTime(START - between(12, 30) * DAY, { alignIfVisible: true, driver: true });
    };
    /** Nothing happens any more: the window is over, or its last bar is out of view to the right. */
    const settled = async () => {
      c.setHidden(false);
      await pass(60_000);
      const atEnd = c.drawn().to >= c.cx.raw.length - 1 - 12;
      expect({ seed, stuck: c.cx.pastWindowEnd !== null && atEnd }).toEqual({ seed, stuck: false });
    };
    for (let burst = 0; burst < 3; burst++) {
      for (let i = between(5, 40); i > 0; i--) {
        act();
        if (rnd() < 0.3) act(); // in the same frame
        await pass(between(1, 90));
        if (rnd() < 0.5) c.setHidden(false);
      }
      await settled();
    }
    // To the present by the wheel alone.
    failing = 0;
    await scrollRight(c, () => c.cx.pastWindowEnd === null);
    expect(lastBar(c.cx)).toBe(newestBar());
    expect(withoutHole(c.cx)).toBe(true);
    // A newer page, an older one and a jump's at most.
    expect(source.most).toBeLessThanOrEqual(3);
    expect(await askedAtRest()).toBe(0);
    c.dispose();
  });
});
