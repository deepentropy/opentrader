import { describe, expect, it } from "vitest";
import { hasLevel1, level1For, printSide, takeLevel1, TAPE_MAX, withTicks, type Print } from "../level1";

describe("level 1 quotes", () => {
  it("keeps the newest quote, and a side a quote does not carry", () => {
    takeLevel1("NASDAQ:L1A", { time: 2000, bid: 10, ask: 10.1, bidSize: 300, askSize: 100, bidExchange: "NSDQ", askExchange: "ARCA" });
    // An older one (a snapshot behind the stream) changes nothing.
    takeLevel1("nasdaq:l1a", { time: 1000, bid: 9, ask: 9.1, bidSize: 1, askSize: 1 });
    expect(level1For("NASDAQ:L1A")).toEqual({ time: 2000, bid: 10, ask: 10.1, bidSize: 300, askSize: 100, bidExchange: "NSDQ", askExchange: "ARCA" });
    takeLevel1("NASDAQ:L1A", { time: 3000, bid: null, ask: 10.2, bidSize: null, askSize: 500 });
    // A new ask without its exchange: not known; the bid keeps its own.
    expect(level1For("NASDAQ:L1A")).toEqual({ time: 3000, bid: 10, ask: 10.2, bidSize: 300, askSize: 500, bidExchange: "NSDQ", askExchange: null });
    // The same bid again without its exchange (a snapshot): the exchange known for it stays.
    takeLevel1("NASDAQ:L1A", { time: 4000, bid: 10, ask: 10.2, bidSize: 200, askSize: 500, askExchange: "EDGX" });
    expect(level1For("NASDAQ:L1A")).toMatchObject({ bidExchange: "NSDQ", askExchange: "EDGX" });
    expect(level1For("NASDAQ:NONE")).toBeUndefined();
    expect(level1For(undefined)).toBeUndefined();
  });

  it("has none for an imported series, an economic one or a formula", () => {
    expect(hasLevel1("NASDAQ:AAPL")).toBe(true);
    expect(hasLevel1("LOCAL:MYDATA")).toBe(false);
    expect(hasLevel1("NASDAQ:AAPL/NASDAQ:MSFT")).toBe(false);
    expect(hasLevel1(undefined)).toBe(false);
  });
});

describe("the tape", () => {
  const quote = { bid: 10, ask: 10.1 };

  it("gives a trade its side from the quote, else from the price before", () => {
    expect(printSide(10.1, quote, undefined)).toBe(1);
    expect(printSide(10.2, quote, undefined)).toBe(1);
    expect(printSide(10, quote, undefined)).toBe(-1);
    expect(printSide(10.05, quote, undefined)).toBe(0);
    const before: Print = { timeMs: 1, price: 10, size: 1, side: -1 };
    expect(printSide(10.01, undefined, before)).toBe(1);
    expect(printSide(9.99, undefined, before)).toBe(-1);
    expect(printSide(10, undefined, before)).toBe(-1);
    expect(printSide(10, undefined, undefined)).toBe(0);
  });

  it("puts the new trades on top, newest first, and drops the ones it has", () => {
    const first = withTicks([], [{ timeMs: 1000, price: 10, volume: 100 }, { timeMs: 1001, price: 10.1, volume: 50 }], quote);
    expect(first.map((p) => [p.timeMs, p.side])).toEqual([[1001, 1], [1000, -1]]);
    const next = withTicks(first, [{ timeMs: 900, price: 9, volume: 1 }, { timeMs: 1002, price: 10.05, volume: 7 }], quote);
    expect(next.map((p) => p.timeMs)).toEqual([1002, 1001, 1000]);
    expect(next[0]).toEqual({ timeMs: 1002, price: 10.05, size: 7, side: 0 });
    expect(withTicks(first, [], quote)).toBe(first);
  });

  it("keeps a bounded number of trades", () => {
    const ticks = Array.from({ length: TAPE_MAX + 50 }, (_, i) => ({ timeMs: i, price: 10, volume: 1 }));
    const prints = withTicks([], ticks, undefined);
    expect(prints).toHaveLength(TAPE_MAX);
    expect(prints[0].timeMs).toBe(TAPE_MAX + 49);
  });
});
