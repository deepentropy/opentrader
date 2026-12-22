import { describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import type { Drawing, NewDrawing } from "lightweight-charts-drawing/core/types";
import type { PaneChart, TabChart } from "../../shell/tabs";

// A chart shows its pane-only, layout and global drawings as one list. "Bring to front" / "Send to back" and the
// Object tree drag order that list, whichever scope each drawing is kept in.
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
const line = (price: number): NewDrawing =>
  ({ kind: "horizontal-line", points: [{ time: 1_700_000_000, price }] }) as unknown as NewDrawing;

const { byLevel, levelOf, withLevels } = await import("../../chart/tree-order");
const { setSyncMode } = await import("../drawing-tools-state");

function setup() {
  let store!: ReturnType<typeof createDrawingStore>;
  const undo = createUndoHistory((e, side) => {
    if (e.kind === undefined) for (const s of e.slices ?? []) store.restoreSlice(s.key, s[side], s[side === "before" ? "after" : "before"]);
  });
  const make = () =>
    createDrawingStore(
      { tabs: () => [tab], mountedTabs: () => new Set(["tab-1"]), activeTab: () => tab, activePaneState: () => pane, patchActivePane: () => {} } as never,
      undo,
    );
  store = make();
  const view = store.drawingKeyFor(pane, "tab-1");
  const add = (mode: "none" | "layout" | "global", price: number) => {
    setSyncMode(mode);
    return store.addDrawingToSymbol(view, line(price));
  };
  const ids = () => store.drawingsFor(view).map((d) => d.id);
  /** What a chart opened later (or the next start) shows. */
  const reloaded = () => make().drawingsFor(view).map((d) => d.id);
  return { store, undo, view, add, ids, reloaded };
}

const root = (run: (t: ReturnType<typeof setup>) => void) => () =>
  createRoot((dispose) => {
    stored.clear();
    run(setup());
    dispose();
  });

describe("order of drawings kept in different sync scopes", () => {
  it("Bring to front puts a chart's own drawing over a shared one, saved and undone as one step", root((t) => {
    const local = t.add("none", 100);
    const shared = t.add("global", 101);
    expect(t.ids()).toEqual([local, shared]);
    t.store.reorderDrawingForSymbol(t.view, local, "front");
    expect(t.ids()).toEqual([shared, local]);
    expect(t.reloaded()).toEqual([shared, local]);
    // Each stays in its scope.
    expect(t.store.drawingSyncForSymbol(t.view, local)).toBe("none");
    expect(t.store.drawingSyncForSymbol(t.view, shared)).toBe("global");
    t.undo.undo();
    expect(t.ids()).toEqual([local, shared]);
    t.undo.redo();
    expect(t.ids()).toEqual([shared, local]);
  }));

  it("Send to back and one step forward / backward go across scopes", root((t) => {
    const [a, b] = [t.add("none", 100), t.add("none", 101)];
    const c = t.add("layout", 102);
    const g = t.add("global", 103);
    t.store.reorderDrawingForSymbol(t.view, g, "back");
    expect(t.ids()).toEqual([g, a, b, c]);
    t.store.reorderDrawingForSymbol(t.view, g, "forward");
    expect(t.ids()).toEqual([a, g, b, c]);
    t.store.reorderDrawingForSymbol(t.view, c, "backward");
    expect(t.ids()).toEqual([a, g, c, b]);
    expect(t.reloaded()).toEqual([a, g, c, b]);
    // Two steps: the two moves of the same drawing in a row are one.
    t.undo.undo();
    t.undo.undo();
    expect(t.ids()).toEqual([a, b, c, g]);
  }));

  it("an Object tree drag goes across scopes", root((t) => {
    const local = t.add("none", 100);
    const [g1, g2] = [t.add("global", 101), t.add("global", 102)];
    // The tree lists the front one first: dropped between the two shared ones.
    t.store.moveDrawingToDisplayIndex(local, 1);
    expect(t.ids()).toEqual([g1, local, g2]);
    t.store.placeDrawingsForSymbol(t.view, [local, g2, g1], {});
    expect(t.ids()).toEqual([g1, g2, local]);
    expect(t.reloaded()).toEqual([g1, g2, local]);
  }));

  it("a new drawing is in front of all the others", root((t) => {
    const shared = t.add("global", 100);
    const local = t.add("none", 101);
    const shared2 = t.add("global", 102);
    expect(t.ids()).toEqual([shared, local, shared2]);
  }));

  it("Bring to front of the front one is no undo step", root((t) => {
    t.add("none", 100);
    const shared = t.add("global", 101);
    const steps = t.undo.undoStack().length;
    t.store.reorderDrawingForSymbol(t.view, shared, "front");
    expect(t.undo.undoStack()).toHaveLength(steps);
  }));
});

describe("withLevels", () => {
  it("gives any order back from the scopes, whatever the levels before", () => {
    const scope = (d: Drawing) => Number(d.id[0]);
    let list = ["0a", "0b", "1a", "2a", "2b"].map((id) => ({ id }) as unknown as Drawing);
    // Each step takes the order after some shuffle of the one before.
    for (let n = 0; n < 200; n++) {
      const wanted = list.slice();
      const [d] = wanted.splice(n % 5, 1);
      wanted.splice((n * 7 + 3) % 5, 0, d);
      const placed = withLevels(wanted, scope);
      // As kept: one array per scope.
      list = byLevel([0, 1, 2].flatMap((k) => placed.filter((x) => scope(x) === k)));
      expect(list.map((x) => x.id)).toEqual(wanted.map((x) => x.id));
      expect(Math.max(...list.map((x) => Math.abs(levelOf(x))))).toBeLessThan(200);
      expect(withLevels(list, scope)).toBe(list);
    }
  });
});
