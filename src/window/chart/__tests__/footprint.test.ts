import { describe, expect, it } from "vitest";
import type { UTCTimestamp } from "lightweight-charts";
import {
  buildFootprints,
  DEFAULT_FOOTPRINT_INPUTS,
  footprintRowSize,
  markImbalances,
  unitSides,
  type FootprintLevel,
  type IntrabarUnit,
} from "../footprint";
import type { OHLC } from "../chart-types";

const bar = (time: number, open: number, high: number, low: number, close: number, volume = 0): OHLC => ({
  time: time as UTCTimestamp, open, high, low, close, volume,
});
const unit = (time: number, open: number, high: number, low: number, close: number, volume: number): IntrabarUnit => ({
  time, open, high, low, close, volume,
});
const tick = (time: number, price: number, volume: number) => unit(time, price, price, price, price, volume);

describe("unitSides", () => {
  it("follows the reference's up/down rules for bars", () => {
    const sides = unitSides([
      unit(0, 10, 11, 9, 10, 1), // first, flat: buy
      unit(1, 10, 11, 9, 9, 1), // close < open: sell
      unit(2, 9, 10, 8, 9, 1), // flat, same close as before: keeps sell
      unit(3, 9, 10, 8, 9.5, 1), // close > open: buy
      unit(4, 10, 10, 9, 10, 1), // flat, above the previous close: buy
      unit(5, 9, 10, 8, 9, 1), // flat, below the previous close: sell
    ]);
    expect([...sides]).toEqual([1, -1, -1, 1, 1, -1]);
  });

  it("is the tick rule on ticks", () => {
    expect([...unitSides([tick(0, 5, 1), tick(0.1, 5, 1), tick(0.2, 4, 1), tick(0.3, 4, 1), tick(0.4, 6, 1)])]).toEqual([1, 1, -1, -1, 1]);
  });
});

describe("footprintRowSize", () => {
  it("takes the manual ticks per row", () => {
    expect(footprintRowSize([], { ...DEFAULT_FOOTPRINT_INPUTS, rowSize: "Manual", ticksPerRow: 25 }, 0.01)).toBeCloseTo(0.25);
  });

  it("takes 0.2 × the latest ATR in ticks", () => {
    // True range 2 on every bar: ATR 2, row = 0.4 = 40 ticks of 0.01.
    const bars = Array.from({ length: 30 }, (_, i) => bar(i * 60, 100, 101, 99, 100));
    expect(footprintRowSize(bars, DEFAULT_FOOTPRINT_INPUTS, 0.01)).toBeCloseTo(0.4);
  });
});

describe("markImbalances", () => {
  it("compares buys with the sells of the row below and sells with the buys of the row above", () => {
    const levels: FootprintLevel[] = [
      { price: 0, buy: 10, sell: 10 },
      { price: 1, buy: 31, sell: 5 }, // buy 31 ≥ 3 × 10 (sell below)
      { price: 2, buy: 2, sell: 90 }, // sell 90 ≥ 3 × 20 (buy above); its sell 5 below is not 3 × 2
      { price: 3, buy: 20, sell: 1 },
    ];
    markImbalances(levels, DEFAULT_FOOTPRINT_INPUTS);
    expect(levels.map((l) => l.imbalance)).toEqual([undefined, "buy", "sell", undefined]);
  });

  it("ignores zeros and small volumes when asked", () => {
    const levels: FootprintLevel[] = [{ price: 0, buy: 0, sell: 0 }, { price: 1, buy: 5, sell: 0 }];
    markImbalances(levels, DEFAULT_FOOTPRINT_INPUTS);
    expect(levels[1].imbalance).toBe("buy");
    markImbalances(levels, { ...DEFAULT_FOOTPRINT_INPUTS, ignoreZeros: true });
    expect(levels[1].imbalance).toBeUndefined();
    markImbalances(levels, { ...DEFAULT_FOOTPRINT_INPUTS, minimalVolume: 6 });
    expect(levels[1].imbalance).toBeUndefined();
  });
});

describe("buildFootprints", () => {
  const raw = [bar(0, 10, 12, 10, 12), bar(60, 12, 12, 10, 10), bar(120, 10, 11, 10, 11)];

  it("puts each tick's volume in its row with its side", () => {
    const data = {
      ticks: true,
      incomplete: false,
      layers: [{ interval: "1T", units: [tick(0, 10, 5), tick(10, 11, 3), tick(20, 11, 2), tick(30, 10.5, 4), tick(70, 12, 1)] }],
    };
    const r = buildFootprints(raw, data, DEFAULT_FOOTPRINT_INPUTS, 1, 60, null);
    const fp = r.items[0].fp!;
    expect(fp.levels.map((l) => [l.price, l.buy, l.sell])).toEqual([[10, 5, 4], [11, 5, 0], [12, 0, 0]]);
    expect(fp.buy).toBe(10);
    expect(fp.sell).toBe(4);
    expect(fp.poc).toBe(10);
    // Running delta: 5, 8, 10, 6.
    expect(fp.minDelta).toBe(5);
    expect(fp.maxDelta).toBe(10);
    expect(r.items[1].fp?.buy).toBe(1);
    // No tick in the third bar: a plain candle.
    expect(r.items[2].fp).toBeUndefined();
  });

  it("takes the finest layer covering a bar, coarser ones further back", () => {
    const fine = { interval: "5S", units: [unit(60, 12, 12, 11, 11, 4), unit(125, 10, 11, 10, 11, 6)] };
    const coarse = { interval: "1", units: [unit(0, 10, 12, 10, 12, 9), unit(60, 12, 12, 10, 10, 8), unit(120, 10, 11, 10, 11, 7)] };
    const r = buildFootprints(raw, { ticks: false, incomplete: false, layers: [fine, coarse] }, DEFAULT_FOOTPRINT_INPUTS, 1, 60, null);
    expect(r.items.map((i) => i.fp?.interval)).toEqual(["1", "5S", "5S"]);
    // The 1-minute bar spreads its 9 over the rows 10, 11 and 12.
    expect(r.items[0].fp!.levels.map((l) => l.buy)).toEqual([3, 3, 3]);
  });

  it("keeps a gap's units out of the bar before it", () => {
    const r = buildFootprints(
      [bar(0, 10, 10, 10, 10), bar(3600, 10, 10, 10, 10)],
      { ticks: true, incomplete: false, layers: [{ interval: "1T", units: [tick(10, 10, 1), tick(600, 10, 7)] }] },
      DEFAULT_FOOTPRINT_INPUTS, 1, 60, null,
    );
    expect(r.items[0].fp?.buy).toBe(1);
    expect(r.items[1].fp).toBeUndefined();
  });

  it("projects stacked imbalances until a later bar trades through them", () => {
    const bars = [bar(0, 10, 13, 10, 13), bar(60, 13, 14, 13, 14), bar(120, 14, 14, 11, 11)];
    const units = [tick(0, 10, 1), tick(1, 11, 9), tick(2, 12, 9), tick(3, 13, 9), tick(60, 14, 1), tick(120, 11, 1)];
    const r = buildFootprints(bars, { ticks: true, incomplete: false, layers: [{ interval: "1T", units }] },
      { ...DEFAULT_FOOTPRINT_INPUTS, stacked: true, stackedCount: 2 }, 1, 60, null);
    expect(r.items[0].fp!.levels.map((l) => l.imbalance)).toEqual([undefined, "buy", "buy", "buy"]);
    // Bar 1 (13-14) trades through row 13, bar 2 (11-14) through rows 11 and 12.
    expect(r.stacked).toEqual([
      { start: 0, end: 2, price: 11, kind: "buy" },
      { start: 0, end: 2, price: 12, kind: "buy" },
      { start: 0, end: 1, price: 13, kind: "buy" },
    ]);
  });

  it("finds an unfinished auction where both sides traded at the high", () => {
    const bars = [bar(0, 10, 12.5, 10, 12), bar(60, 12, 13, 12, 13)];
    const units = [tick(0, 10, 1), tick(1, 12, 1), tick(2, 11, 1), tick(3, 12.5, 1), tick(4, 12, 1)];
    const r = buildFootprints(bars, { ticks: true, incomplete: false, layers: [{ interval: "1T", units }] },
      { ...DEFAULT_FOOTPRINT_INPUTS, unfinishedAuction: true }, 1, 60, null);
    expect(r.auctions).toEqual([{ start: 0, end: 1, price: 12, kind: "high" }]);
  });

  it("restarts the session delta each day", () => {
    const bars = [bar(0, 1, 1, 1, 1), bar(60, 1, 1, 1, 1), bar(86400, 1, 1, 1, 1)];
    const units = [tick(0, 1, 2), tick(60, 1, 3), tick(86400, 1, 4)];
    const r = buildFootprints(bars, { ticks: true, incomplete: false, layers: [{ interval: "1T", units }] }, DEFAULT_FOOTPRINT_INPUTS, 1, 60,
      (t) => Math.floor(t / 86400));
    expect(r.items.map((i) => i.stats?.sessionCvd)).toEqual([2, 5, 4]);
    expect(r.items[1].stats?.volumeChange).toBeCloseTo(50);
  });
});
