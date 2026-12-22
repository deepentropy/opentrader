import { describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import type { Drawing, NewDrawing } from "lightweight-charts-drawing/core/types";
import type { PaneChart, TabChart } from "../../shell/tabs";

// Clone puts the copy half a percent above its source: at the precision of the source's prices, whatever they are (a
// stock under a cent, a crypto pair, a rate, an oscillator).
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/solid.js" as string));
vi.stubGlobal("window", new EventTarget());
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() { return stored.size; },
});
vi.mock("../../../components/Dialogs", () => ({ showConfirm: vi.fn() }));
vi.mock("../../../data/alert-store", () => ({ alertStore: { rules: () => [], remove: () => {} } }));

const { createUndoHistory } = await import("../../shell/undo-history");
const { createDrawingStore } = await import("../drawing-store");

const SYMBOL = "NASDAQ:AAPL";
const pane = { id: "pane-1", symbol: SYMBOL, interval: "1D", indicators: [] } as unknown as PaneChart;
const tab = { id: "tab-1", layout: "s", panes: [pane], activePane: 0 } as unknown as TabChart;
const trend = (a: number, b: number) =>
  ({ kind: "trend-line", points: [{ time: 1_700_000_000, price: a }, { time: 1_700_086_400, price: b }] }) as unknown as NewDrawing;
const prices = (d: Drawing) => d.points.map((p) => (p as { price: number }).price);

describe("clone of a drawing", () => {
  it.each([
    [[0.00002431, 0.00002502], [0.00002443155, 0.0000251451]],
    [[1.08345, 0.0041], [1.08886725, 0.0041205]],
    [[100, 250.4], [100.5, 251.652]],
  ])("of points at %j puts the copy at %j", (from, to) => {
    createRoot((dispose) => {
      const store = createDrawingStore(
        { tabs: () => [tab], mountedTabs: () => new Set(["tab-1"]), activeTab: () => tab, activePaneState: () => pane, patchActivePane: () => {} } as never,
        createUndoHistory(() => {}),
      );
      const view = store.drawingKeyFor(pane, "tab-1");
      stored.clear();
      const known = new Set(store.drawingsFor(view).map((d) => d.id));
      const src = [store.addDrawingToSymbol(view, trend(from[0], from[1])), store.addDrawingToSymbol(view, trend(from[0], from[1]))];
      src.forEach((id) => known.add(id));
      // One drawing, then a selection.
      store.cloneDrawingForSymbol(view, src[0]);
      store.cloneDrawingForSymbol(view, src);
      const clones = store.drawingsFor(view).filter((d) => !known.has(d.id));
      expect(clones.map(prices)).toEqual([to, to, to]);
      dispose();
    });
  });
});
