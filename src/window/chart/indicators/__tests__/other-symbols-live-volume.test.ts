/*
 * Live volume of another symbol's weekly / monthly bars read by a study: an update's volume is the current day's so
 * far (LiveBar.dayTime), put on top of the days before it, once.
 */
import { describe, expect, it, vi } from "vitest";

const DAY = 86400;
// Monday 02/11/2026 and the Monday after, 00:00 UTC.
const W0 = Date.UTC(2026, 10, 2) / 1000;
const W1 = W0 + 7 * DAY;

type Live = { time: number; open: number; high: number; low: number; close: number; volume: number; dayTime?: number };
/** The daily bars of the loaded week. */
const loaded = vi.hoisted(() => ({ daily: null as { time: number; volume: number }[] | null }));
const live = vi.hoisted(() => ({ onBar: null as ((bar: Live) => void) | null }));

vi.mock("../../../../data/datafeed", () => ({
  getBars: vi.fn(async () => ({ bars: [{ time: W0, open: 10, high: 12, low: 9, close: 11, volume: 5_000 }], daily: loaded.daily })),
  getBarsBefore: vi.fn(async () => []),
  getEvents: vi.fn(async () => []),
  isIntradayResolution: (r: string) => /^\d+$/.test(r),
  isSecondResolution: (r: string) => /S$/.test(r),
  isSupportedResolution: () => true,
  setLiveSymbol: vi.fn(async () => {}),
  subscribeBars: vi.fn(async (_sym: unknown, _res: unknown, onBar: (bar: Live) => void) => {
    live.onBar = onBar;
    return () => {};
  }),
}));
vi.mock("../../../../backtester/oakscript", () => ({ scriptBars: (b: unknown[]) => b }));
vi.mock("../script-chart", () => ({ scriptChartContext: () => undefined, symbolDetails: () => ({}), symbolDetailsLoaded: async () => undefined, scriptSymbolFields: () => ({}) }));

import { OtherSymbolBars } from "../other-symbols";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A study reading the weekly bars of a symbol: the loaded week holds a volume of 5000. */
async function weeklyBars(daily: { time: number; volume: number }[]) {
  loaded.daily = daily;
  live.onBar = null;
  const s = new OtherSymbolBars(() => {}, "t");
  s.setChartSpan(W0, DAY, "1D");
  s.bars("NASDAQ:SPY", "W", "1D");
  await tick();
  await tick();
  /** The day `dayTime` traded `volume` so far. */
  const update = (time: number, dayTime: number, volume: number) =>
    live.onBar!({ time, open: 11, high: 11.5, low: 10.8, close: 11.2, volume, dayTime });
  return { update, volumes: () => s.bars("NASDAQ:SPY", "W", "1D")!.map((b) => b.volume), dispose: () => s.dispose() };
}

describe("live volume of another symbol's weekly bar", () => {
  it("a week started by an update holds each day's volume once", async () => {
    const w = await weeklyBars([{ time: W0, volume: 5_000 }]);
    w.update(W1, W1, 100);
    w.update(W1, W1, 150);
    expect(w.volumes()).toEqual([5_000, 150]);
    // The next day comes on top.
    w.update(W1, W1 + DAY, 40);
    w.update(W1, W1 + DAY, 60);
    expect(w.volumes()).toEqual([5_000, 210]);
    w.dispose();
  });

  it("a loaded week that has the current day's bar in it does not count that day twice", async () => {
    const w = await weeklyBars([{ time: W0, volume: 3_000 }, { time: W0 + DAY, volume: 2_000 }]);
    w.update(W0, W0 + DAY, 2_500);
    expect(w.volumes()).toEqual([5_500]);
    w.dispose();
  });

  it("a loaded week without the current day's bar gets the day on top", async () => {
    const w = await weeklyBars([{ time: W0, volume: 3_000 }, { time: W0 + DAY, volume: 2_000 }]);
    w.update(W0, W0 + 2 * DAY, 300);
    w.update(W0, W0 + 2 * DAY, 400);
    expect(w.volumes()).toEqual([5_400]);
    w.dispose();
  });
});
