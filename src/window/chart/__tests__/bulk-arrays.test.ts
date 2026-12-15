import { describe, expect, it } from "vitest";
import { prependAll, pushAll } from "../bulk-arrays";
import { ReplayFeed } from "../replay-feed";
import type { OHLC } from "../chart-types";

// Past about a hundred thousand arguments, push(...items) / unshift(...items) throw "Maximum call stack size exceeded".
const MANY = 500_000;

describe("bulk array helpers", () => {
  it("prepend and append in order, in place", () => {
    const a = [3, 4];
    const same = a;
    prependAll(a, [1, 2]);
    pushAll(a, [5, 6]);
    prependAll(a, []);
    expect(a).toBe(same);
    expect(a).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("take more items than a call can have arguments", () => {
    const big = Array.from({ length: MANY }, (_, i) => i);
    expect(() => [].unshift(...(big as never[]))).toThrow(RangeError);
    const a = [MANY];
    prependAll(a, big);
    pushAll(a, [MANY + 1]);
    expect(a.length).toBe(MANY + 2);
    expect(a[0]).toBe(0);
    expect(a[MANY - 1]).toBe(MANY - 1);
    expect(a[MANY + 1]).toBe(MANY + 1);
  });

  it("a replay takes only the bars of a page older than its first bar", () => {
    const bar = (time: number): OHLC => ({ time, open: 1, high: 1, low: 1, close: 1 }) as OHLC;
    // The replay started on a window of bars from 1000 while a page asked before 5000 was in flight.
    const feed = new ReplayFeed([bar(1000), bar(1001), bar(1002)], 1001, false);
    feed.prepend([bar(990), bar(4000), bar(4999)]);
    expect(feed.full.map((b) => b.time)).toEqual([990, 1000, 1001, 1002]);
    expect(feed.shown.map((b) => b.time)).toEqual([990, 1000, 1001]);
    feed.prepend([bar(2000)]);
    expect(feed.full).toHaveLength(4);
    expect(feed.advanceTo(1002).map((c) => c.bar.time)).toEqual([1002]);
  });

  it("a replay takes a long scroll-back of older bars", () => {
    const bar = (time: number): OHLC => ({ time, open: 1, high: 1, low: 1, close: 1 }) as OHLC;
    const loaded = Array.from({ length: 10 }, (_, i) => bar(MANY + i));
    const feed = new ReplayFeed(loaded, MANY + 5, false);
    const older = Array.from({ length: MANY }, (_, i) => bar(i));
    feed.prepend(older);
    expect(feed.full.length).toBe(MANY + 10);
    expect(feed.shown[0].time).toBe(0);
    expect(feed.shown[MANY].time).toBe(MANY);
  });
});
