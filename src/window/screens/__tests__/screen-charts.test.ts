import { describe, expect, it } from "vitest";
import { claimPanes } from "../screen-charts";
import type { PaneChart } from "../../shell/tabs";

const pane = (id: string, extra: Partial<PaneChart> = {}): PaneChart =>
  ({ id, symbol: "NASDAQ:AAPL", interval: "1", chartType: "candle", session: "ETH", indicators: ["volume"], ...extra }) as PaneChart;
let n = 0;
const newId = () => `new-${++n}`;
const fresh = (seed: { symbol: string; interval: string }) => pane(newId(), seed);

describe("claimPanes", () => {
  it("keeps each window's pane, in the windows' order, and drops the others", () => {
    const a = pane("a");
    const b = pane("b");
    const c = pane("c");
    const r = claimPanes([a, b, c], 2, [{ id: "w2", pane: "c", symbol: "X", interval: "1" }, { id: "w1", pane: "a", symbol: "X", interval: "1" }], fresh, newId);
    expect(r.panes.map((p) => p.id)).toEqual(["c", "a"]);
    expect(r.activePane).toBe(0);
    expect(r.assign).toEqual({});
    expect(r.changed).toBe(true);
  });

  it("gives a new window a pane from its symbol and interval", () => {
    const r = claimPanes([pane("a")], 0, [{ id: "w1", pane: "a", symbol: "X", interval: "1" }, { id: "w2", symbol: "NYSE:IBM", interval: "5" }], fresh, newId);
    expect(r.panes[1]).toMatchObject({ symbol: "NYSE:IBM", interval: "5" });
    expect(r.assign).toEqual({ w2: r.panes[1].id });
  });

  it("gives a copied window a copy of the pane it shared", () => {
    const a = pane("a", { interval: "5", chartType: "line", indicators: ["volume", "rsi"], visibleLogicalRange: { from: 1, to: 2 } });
    const r = claimPanes([a], 0, [{ id: "w1", pane: "a", symbol: "X", interval: "1" }, { id: "w2", pane: "a", symbol: "X", interval: "1" }], fresh, newId);
    expect(r.panes[0]).toBe(a);
    expect(r.panes[1]).toMatchObject({ interval: "5", chartType: "line", indicators: ["volume", "rsi"], visibleLogicalRange: undefined });
    expect(r.panes[1].id).not.toBe("a");
    expect(r.assign).toEqual({ w2: r.panes[1].id });
  });

  it("keeps one pane when no window shows a chart, and reports no change when all is claimed", () => {
    const a = pane("a");
    expect(claimPanes([a], 0, [], fresh, newId)).toMatchObject({ panes: [a], changed: false });
    expect(claimPanes([a], 0, [{ id: "w1", pane: "a", symbol: "X", interval: "1" }], fresh, newId)).toMatchObject({ changed: false, assign: {} });
  });
});
