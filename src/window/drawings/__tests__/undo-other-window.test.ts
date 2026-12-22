import { describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import type { Drawing, NewDrawing } from "lightweight-charts-drawing/core/types";
import type { PaneChart, TabChart } from "../../shell/tabs";

// Drawings are shared by symbol: another window (or the account sync) may change a symbol's list after a step made in
// this one. Undo and redo take back or make again the step only, and leave the other window's work.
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

const kv = await import("../../../data/kv");
const { createUndoHistory } = await import("../../shell/undo-history");
const { createChartEdits } = await import("../../shell/chart-edits");
const { createDrawingStore } = await import("../drawing-store");
const { applyDrawingStep } = await import("../drawing-step");

const SYMBOL = "NASDAQ:AAPL";
const pane = { id: "pane-1", symbol: SYMBOL, interval: "1D", indicators: [] } as unknown as PaneChart;
const tab = { id: "tab-1", layout: "s", panes: [pane], activePane: 0 } as unknown as TabChart;
const line = (price: number): NewDrawing =>
  ({ kind: "horizontal-line", points: [{ time: 1_700_000_000, price }] }) as unknown as NewDrawing;


/** The store, the history and the chart edits wired as App does; `external`: the symbol's list as another window saves it. */
function setup() {
  let edits!: ReturnType<typeof createChartEdits>;
  const undo = createUndoHistory((e, side) => edits.applyUndoEntry(e, side));
  const tabs = { tabs: () => [tab], tabOf: () => tab, patchTab: () => {}, mountedTabs: () => new Set(["tab-1"]), activeTab: () => tab, activePaneState: () => pane, patchActivePane: () => {} } as never;
  const store = createDrawingStore(tabs, undo);
  edits = createChartEdits(tabs, undo, store);
  const view = store.drawingKeyFor(pane, "tab-1");
  const list = () => store.drawingsFor(view);
  const ids = () => list().map((d) => d.id);
  const savedIds = () => (JSON.parse(stored.get(`ot:drawings:${SYMBOL}`) ?? "[]") as Drawing[]).map((d) => d.id);
  const external = (change: (l: Drawing[]) => Drawing[]) => kv.applyFromSync(`ot:drawings:${SYMBOL}`, JSON.stringify(change(JSON.parse(JSON.stringify(list())))));
  const theirs = (id: string) => ({ ...line(120), id, style: {} }) as Drawing;
  const price = (id: string) => (list().find((d) => d.id === id)!.points[0] as { price: number }).price;
  const moveTo = (id: string, p: number) => store.updateDrawingForSymbol(view, { ...list().find((d) => d.id === id)!, points: [{ time: 1_700_000_000, price: p }] } as Drawing);
  return { store, undo, view, list, ids, savedIds, external, theirs, price, moveTo };
}

const root = (run: (t: ReturnType<typeof setup>) => void) => () =>
  createRoot((dispose) => {
    stored.clear();
    run(setup());
    dispose();
  });

describe("undo of a drawing step with another window drawing on the same symbol", () => {
  it("takes back a created drawing and keeps the other window's, redo too", root((t) => {
    const mine = t.store.addDrawingToSymbol(t.view, line(100));
    t.external((l) => [...l, t.theirs("other")]);
    expect(t.ids()).toEqual([mine, "other"]);
    t.undo.undo();
    expect(t.ids()).toEqual(["other"]);
    expect(t.savedIds()).toEqual(["other"]);
    t.undo.redo();
    expect(t.ids().sort()).toEqual([mine, "other"].sort());
    expect(t.savedIds()).toEqual(t.ids());
  }));

  it("brings back removed drawings at their places", root((t) => {
    const [a, b, c] = [100, 101, 102].map((p) => t.store.addDrawingToSymbol(t.view, line(p)));
    t.store.removeDrawingsForSymbol(t.view, [a, c]);
    t.external((l) => [...l, t.theirs("other")]);
    t.undo.undo();
    expect(t.ids()).toEqual([a, b, c, "other"]);
    t.undo.redo();
    expect(t.ids()).toEqual([b, "other"]);
  }));

  it("puts moved drawings back, not what the other window changed of them", root((t) => {
    const [a, b] = [100, 101].map((p) => t.store.addDrawingToSymbol(t.view, line(p)));
    t.moveTo(a, 110);
    // The other window locks it, and removes the second one.
    t.external((l) => l.filter((d) => d.id !== b).map((d) => ({ ...d, locked: true })));
    t.undo.undo();
    expect(t.price(a)).toBe(100);
    expect(t.list()[0].locked).toBe(true);
    expect(t.ids()).toEqual([a]);
    t.undo.redo();
    expect(t.price(a)).toBe(110);
    // The step that made the drawing removed there: nothing to take back.
    t.undo.undo();
    t.undo.undo();
    expect(t.ids()).toEqual([a]);
  }));

  it("puts the order back", root((t) => {
    const [a, b, c] = [100, 101, 102].map((p) => t.store.addDrawingToSymbol(t.view, line(p)));
    t.store.reorderDrawingForSymbol(t.view, a, "front");
    expect(t.ids()).toEqual([b, c, a]);
    t.external((l) => [...l, t.theirs("other")]);
    t.undo.undo();
    expect(t.ids().filter((id) => id !== "other")).toEqual([a, b, c]);
    expect(t.ids()).toContain("other");
    t.undo.redo();
    expect(t.ids().filter((id) => id !== "other")).toEqual([b, c, a]);
  }));

  it("a drawing that arrives during a drag is not part of the drag's step", root((t) => {
    const mine = t.store.addDrawingToSymbol(t.view, line(100));
    t.moveTo(mine, 101);
    t.external((l) => [...l, t.theirs("other")]);
    t.moveTo(mine, 102);
    expect(t.undo.undoStack()).toHaveLength(2);
    t.undo.undo();
    expect(t.price(mine)).toBe(100);
    expect(t.ids()).toEqual([mine, "other"]);
  }));
});

describe("applyDrawingStep", () => {
  const d = (id: string, more: object = {}) => ({ id, kind: "horizontal-line", points: [{ time: 1, price: 1 }], style: {}, ...more }) as unknown as Drawing;
  it("gives the other side exactly when nothing changed elsewhere", () => {
    const lists = [
      [],
      [d("a"), d("b"), d("c")],
      [d("c"), d("a"), d("b")],
      [d("x"), d("b", { locked: true }), d("y"), d("a")],
      [d("b", { hidden: true, text: "t" })],
    ];
    for (const from of lists) for (const to of lists) expect(applyDrawingStep(from, from, to)).toEqual(to);
  });
});
