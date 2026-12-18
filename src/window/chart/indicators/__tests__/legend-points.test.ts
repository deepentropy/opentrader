/** A study's legend values found by bar time: a script's plots have no point on the bars without a value, so its plot
 *  lists differ in length (a 20 and a 50 bar average: the second starts 30 bars later). */
import { describe, expect, it } from "vitest";
import { legendPoints } from "../indicator-layer";

const plot = (from: number, to: number, value: (t: number) => number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ time: (from + i) * 100, value: value(from + i) }));

// Bars 0..99: the fast plot has points from bar 19, the slow one from bar 49.
const fast = plot(19, 99, (b) => b + 0.5);
const slow = plot(49, 99, (b) => b + 0.25);
const LAST = 9900;

describe("legendPoints", () => {
  it("gives every plot's value on the last bar", () => {
    expect(legendPoints([fast, slow], undefined, LAST).map((p) => p?.value)).toEqual([99.5, 99.25]);
  });

  it("gives each plot's own value on a bar under the crosshair", () => {
    expect(legendPoints([fast, slow], 6000, LAST).map((p) => p?.value)).toEqual([60.5, 60.25]);
  });

  it("gives no point on a bar a plot has no value on", () => {
    expect(legendPoints([fast, slow], 3000, LAST).map((p) => p?.value)).toEqual([30.5, undefined]);
  });

  it("gives the last bar's values past the last point (the space after the bars)", () => {
    expect(legendPoints([fast, slow], 20000, LAST).map((p) => p?.value)).toEqual([99.5, 99.25]);
  });

  it("does not take points drawn ahead of the bars as the last bar", () => {
    const ahead = plot(10, 125, (b) => b); // offset forward: 26 points after the last bar
    expect(legendPoints([fast, ahead], undefined, LAST).map((p) => p?.value)).toEqual([99.5, 99]);
  });

  it("takes the newest bar of a result still calculating the bar after it", () => {
    expect(legendPoints([fast, slow], undefined, LAST + 100).map((p) => p?.value)).toEqual([99.5, 99.25]);
  });

  it("gives nothing for a plot without points", () => {
    expect(legendPoints([fast, [], undefined], undefined, LAST).map((p) => p?.value)).toEqual([99.5, undefined, undefined]);
  });
});
