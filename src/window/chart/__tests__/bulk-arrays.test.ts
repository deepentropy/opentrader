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
