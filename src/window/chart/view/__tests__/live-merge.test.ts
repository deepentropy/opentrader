/*
 * The chart's merge of live bars and live ticks into its loaded bars: prices, the volume rule of each interval, the
 * bars of N ticks.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Live = { time: number; open: number; high: number; low: number; close: number; volume: number; dayTime?: number; minuteTime?: number; volumeIsIncrement?: boolean };
type TickEvent = { symbol: string; ticks: { timeMs: number | null; price: number | null; volume: number | null }[] };
type Merged = { next: unknown; appended: boolean } | null;
const feed = vi.hoisted(() => ({ onBar: null as ((bar: Live) => Merged) | null, onTicks: null as ((e: TickEvent) => void) | null }));
/** The seconds the symbol's session holds (null: its sessions are not known). */
const session = vi.hoisted(() => ({ holds: null as ((sec: number) => boolean) | null }));

// The view's parts register their listeners when mounted: here at once.
vi.mock("solid-js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("solid-js")>()),
  onMount: (fn: () => void) => fn(),
  createEffect: (fn: () => void) => fn(),
  onCleanup: () => {},
}));
vi.mock("../../../../bindings", () => ({ commands: {} }));
vi.mock("../../../../data/datafeed", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../data/datafeed")>()),
  setLiveSymbol: vi.fn(async () => {}),
  subscribeBars: vi.fn(async (_sym: unknown, _res: unknown, onBar: (bar: Live) => Merged) => {
    feed.onBar = onBar;
    return () => {};
  }),
}));
vi.mock("../../../../data/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../data/session")>()),
  cachedSymbolSessions: () => (session.holds ? { spec: () => ({ contains: session.holds }) } : null),
}));
vi.mock("../../../../data/datafeed-live", () => ({
  setTickSubscription: vi.fn(async () => {}),
  onTicks: vi.fn(async (cb: (e: TickEvent) => void) => {
    feed.onTicks = cb;
    return () => {};
  }),
}));

import { TICK_BAR_GAP } from "../../../../data/tick-bars";
import type { OHLC } from "../../chart-types";
import { paneReads, type ChartCx } from "../context";
import { createLive } from "../live";

const DAY = 86400;
// Monday 02/11/2026 and the Monday after, 00:00 UTC.
const W0 = Date.UTC(2026, 10, 2) / 1000;
const W1 = W0 + 7 * DAY;
const bar = (time: number, volume: number): OHLC => ({ time: time as OHLC["time"], open: 10, high: 12, low: 9, close: 11, volume });

/** A chart on `interval` holding `bars`; `daily`: its daily bars (week and month charts are built from them). */
async function chart(interval: string, bars: OHLC[], daily: OHLC[] = []) {
  const noop = () => {};
  const all = [...bars];
  const props = { symbol: "NASDAQ:AAPL", interval, session: "RTH" as const };
  const core = {
    props,
    ...paneReads(props as ChartCx["props"]),
    paneId: 1,
    // A hidden tab: the bars are merged, the paint waits.
    hidden: () => true,
    history: { loading: false },
    currentTokens: () => ({ styles: {} }),
    refreshIndicatorLegend: noop,
    refreshLegend: noop,
    swapping: false,
    replayActive: false,
    pastWindowEnd: null,
    allBars: all,
    raw: all,
    rawDaily: daily,
    liveBar: (next: OHLC, appended: boolean) => {
      if (appended) all.push(next);
      else all[all.length - 1] = next;
      return true;
    },
  };
  feed.onBar = null;
  feed.onTicks = null;
  const live = createLive(core as unknown as ChartCx);
  await Promise.resolve();
  const update = (b: Partial<Live> & { time: number }) => feed.onBar!({ open: 11, high: 11.5, low: 10.8, close: 11.2, volume: 0, ...b });
  const ticks = (...rows: [timeMs: number | null, price: number | null, volume?: number | null][]) =>
    feed.onTicks!({ symbol: "nasdaq:aapl", ticks: rows.map(([timeMs, price, volume = 1]) => ({ timeMs, price, volume })) });
  return { all, core, live, update, ticks, volumes: () => all.map((b) => b.volume) };
}

beforeEach(() => {
  // The refresh of second charts runs on a timer of the window.
  vi.stubGlobal("window", { setInterval: () => 0 });
  session.holds = null;
});

describe("a live bar into the chart's bars", () => {
  it("extends the last bar: open kept, high and low widened, close taken", async () => {
    const c = await chart("1", [bar(60, 100)]);
    expect(c.update({ time: 60, high: 13, low: 8, close: 12.5, volume: 140 })).toEqual({
      next: { time: 60, open: 10, high: 13, low: 8, close: 12.5, volume: 140 },
      appended: false,
    });
    expect(c.all).toEqual([{ time: 60, open: 10, high: 13, low: 8, close: 12.5, volume: 140 }]);
  });

  it("appends a newer bar as it comes and leaves out an older one", async () => {
    const c = await chart("1", [bar(60, 100)]);
    expect(c.update({ time: 120, open: 11, high: 11.5, low: 10.8, close: 11.2, volume: 7 })).toEqual({
      next: { time: 120, open: 11, high: 11.5, low: 10.8, close: 11.2, volume: 7 },
      appended: true,
    });
    expect(c.update({ time: 60, volume: 999 })).toBeNull();
    expect(c.volumes()).toEqual([100, 7]);
  });

  it("starts the series when there is no bar", async () => {
    const c = await chart("1", []);
    expect(c.update({ time: 60, volume: 5 })?.appended).toBe(true);
    expect(c.all.length).toBe(1);
  });

  it("takes no bar during a symbol change, a replay or a window of past bars", async () => {
    for (const state of [{ swapping: true }, { replayActive: true }, { pastWindowEnd: 500 }]) {
      const c = await chart("1", [bar(60, 100)]);
      Object.assign(c.core, state);
      expect(c.update({ time: 60, volume: 140 })).toBeNull();
      expect(c.update({ time: 120, volume: 140 })).toBeNull();
      expect(c.volumes()).toEqual([100]);
    }
  });
});

describe("volume of the forming bar", () => {
  it("1 minute, 1 day and seconds: the update's volume is the bar's", async () => {
    for (const iv of ["1", "1D", "10S"]) {
      const c = await chart(iv, [bar(60, 100)]);
      c.update({ time: 60, volume: 80 });
      expect(c.volumes()).toEqual([80]);
    }
  });

  it("an update of a part of the bar (a second of a wider seconds bar) is added", async () => {
    const c = await chart("10S", [bar(60, 100)]);
    c.update({ time: 60, volume: 5, volumeIsIncrement: true });
    c.update({ time: 60, volume: 5, volumeIsIncrement: true });
    expect(c.volumes()).toEqual([110]);
  });

  it("other minute bars: the minutes add up on the loaded bar (#475)", async () => {
    for (const iv of ["5", "60", "240"]) {
      // A minute that was over at the load is in the bar; those that start after it come on top.
      const t = (Math.floor(Date.now() / 14_400_000) + 1) * 14_400;
      const c = await chart(iv, [bar(t, 100)]);
      for (const [minute, volume] of [[-120, 30], [1, 20], [1, 50], [2, 60], [2, 60]]) c.update({ time: t, minuteTime: minute < 0 ? t - 86_400 : t + minute * 60, volume });
      expect(c.volumes()).toEqual([210]);
    }
  });

  it("a reload takes the baseline from the new bars", async () => {
    const c = await chart("5", [bar(300, 100)]);
    c.update({ time: 300, minuteTime: 360, volume: 30 });
    c.update({ time: 300, minuteTime: 420, volume: 20 });
    c.all[0] = bar(300, 125);
    c.live.liveVolBase = null;
    c.update({ time: 300, minuteTime: 420, volume: 28 });
    c.update({ time: 300, minuteTime: 420, volume: 40 });
    expect(c.volumes()).toEqual([137]);
  });

  it("week bars: the day's volume on top of the days before, today's loaded part taken off once", async () => {
    // The week holds 5000, of which 1200 are today's (Wednesday) so far.
    const today = W0 + 2 * DAY;
    const c = await chart("1W", [bar(W0, 5_000)], [bar(W0, 2_000), bar(W0 + DAY, 1_800), bar(today, 1_200)]);
    c.update({ time: W0, dayTime: today, volume: 1_500 });
    expect(c.volumes()).toEqual([5_300]);
    c.update({ time: W0, dayTime: today, volume: 1_650 });
    expect(c.volumes()).toEqual([5_450]);
    expect(c.live.liveVolBase).toEqual({ barTime: W0, part: today, base: 3_800 });
    // The next day comes on top of the whole of the days before.
    c.update({ time: W0, dayTime: today + DAY, volume: 40 });
    c.update({ time: W0, dayTime: today + DAY, volume: 60 });
    expect(c.volumes()).toEqual([5_510]);
  });

  it("month and several-day bars follow the week's rule", async () => {
    for (const iv of ["1M", "3D", "2W"]) {
      const c = await chart(iv, [bar(W0, 5_000)], [bar(W0, 5_000)]);
      c.update({ time: W0, dayTime: W0 + DAY, volume: 100 });
      c.update({ time: W0, dayTime: W0 + DAY, volume: 150 });
      expect(c.volumes()).toEqual([5_150]);
    }
  });

  it("a week started by an update holds each day's volume once", async () => {
    const c = await chart("1W", [bar(W0, 5_000)], [bar(W0, 5_000)]);
    c.update({ time: W1, dayTime: W1, volume: 100 });
    c.update({ time: W1, dayTime: W1, volume: 150 });
    expect(c.volumes()).toEqual([5_000, 150]);
    c.update({ time: W1, dayTime: W1 + DAY, volume: 40 });
    expect(c.volumes()).toEqual([5_000, 190]);
  });

  it("a bar without volume counts as none", async () => {
    const c = await chart("1W", [{ time: W0 as OHLC["time"], open: 10, high: 12, low: 9, close: 11 }]);
    c.update({ time: W0, dayTime: W0, volume: 30 });
    expect(c.volumes()).toEqual([30]);
  });
});

describe("live ticks into the bars of a tick chart", () => {
  it("a loaded bar is whole: the next tick starts a bar, which takes N ticks", async () => {
    const c = await chart("3T", [bar(100, 9)]);
    c.ticks([101_000, 20, 2], [101_500, 22, 3], [102_000, 19, 1], [103_000, 21, 4]);
    expect(c.all.slice(1)).toEqual([
      { time: 101, open: 20, high: 22, low: 19, close: 19, volume: 6 },
      { time: 103, open: 21, high: 21, low: 21, close: 21, volume: 4 },
    ]);
  });

  it("goes on with the bar it started across events", async () => {
    const c = await chart("3T", [bar(100, 9)]);
    c.ticks([101_000, 20]);
    c.ticks([101_200, 18], [101_400, 19]);
    c.ticks([105_000, 30]);
    expect(c.all.map((b) => [b.time, b.close, b.volume])).toEqual([[100, 11, 9], [101, 19, 3], [105, 30, 1]]);
  });

  it("bars of one millisecond are kept apart", async () => {
    const c = await chart("1T", [bar(100, 9)]);
    c.ticks([100_000, 20], [101_000, 21]);
    expect(c.all.map((b) => b.time)).toEqual([100, 100 + TICK_BAR_GAP, 101]);
  });

  it("leaves out a tick older than the last bar, one without a time or a price, another symbol's, and all of them before the bars are loaded", async () => {
    const c = await chart("3T", [bar(100, 9)]);
    c.ticks([99_000, 20], [null, 20], [101_000, null]);
    feed.onTicks!({ symbol: "NYSE:IBM", ticks: [{ timeMs: 101_000, price: 20, volume: 1 }] });
    expect(c.all.length).toBe(1);
    const empty = await chart("3T", []);
    empty.ticks([101_000, 20]);
    expect(empty.all.length).toBe(0);
  });

  it("leaves out the ticks out of the chart's session", async () => {
    session.holds = (sec) => sec < 200;
    const c = await chart("3T", [bar(100, 9)]);
    c.ticks([101_000, 20], [200_000, 25], [102_000, 21]);
    expect(c.all.map((b) => [b.time, b.close, b.volume])).toEqual([[100, 11, 9], [101, 21, 2]]);
  });

  it("takes no tick on a chart of time bars", async () => {
    const c = await chart("1", [bar(60, 100)]);
    c.ticks([101_000, 20]);
    expect(c.all.length).toBe(1);
  });

  it("a tick without volume counts as none", async () => {
    const c = await chart("2T", [bar(100, 9)]);
    c.ticks([101_000, 20, null], [101_100, 21, 5]);
    expect(c.all[1].volume).toBe(5);
  });
});
