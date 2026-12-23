import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import type { Drawing } from "lightweight-charts-drawing/core/types";
import type { PaneChart, TabChart } from "../tabs";

// The browser build: effects run (the server build Node resolves to never runs them).
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/solid.js" as string));
vi.stubGlobal("window", new EventTarget());
const stored = new Map<string, string>();
// Each write of the saved layouts is one save.
let layoutWrites = 0;
vi.stubGlobal("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => {
    if (k === "ot:layouts") layoutWrites++;
    stored.set(k, v);
  },
  removeItem: (k: string) => void stored.delete(k),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() { return stored.size; },
});
vi.mock("../../../components/Dialogs", () => ({ showConfirm: vi.fn(), showChoice: vi.fn(() => () => {}) }));
const store = await import("../../../data/layout-store");
const { createSavedLayouts } = await import("../saved-layouts");

const pane = { id: "p1", symbol: "NASDAQ:AAPL", interval: "1D", indicators: [] } as unknown as PaneChart;

function setup(drawingsFor: (key: string) => Drawing[]) {
  const layout = store.createLayout("Mine", { layout: "1", activePane: 0, panes: [pane], drawings: {} } as never);
  const [tabs, setTabs] = createSignal<TabChart[]>([{ id: "t1", layout: "1", panes: [pane], activePane: 0, savedLayoutId: layout.id, savedLayoutName: "Mine" } as unknown as TabChart]);
  const patchActive = (patch: Partial<TabChart>) => setTabs((ts) => [{ ...ts[0], ...patch }]);
  // Effects run once the root is set up: the checks run outside it.
  return createRoot((dispose) => {
    const layouts = createSavedLayouts(
      { tabs, setTabs, activeTab: () => tabs()[0], patchActive, activateTab: () => {} } as never,
      { drawingsFor, setSlice: () => {} },
    );
    return { layouts, patchActive, dispose };
  });
}

describe("layout autosave", () => {
  beforeEach(() => {
    stored.clear();
    vi.useFakeTimers();
    store.setLayoutAutosave(true);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("saves a change once, a moment later, and the layout then reads as saved", () => {
    let drawn: Drawing[] = [];
    const { layouts, patchActive, dispose } = setup(() => drawn);
    vi.advanceTimersByTime(2000);
    layoutWrites = 0;
    drawn = [{ id: "d1" } as unknown as Drawing];
    patchActive({ activePane: 0 });
    expect(layouts.layoutDirty()).toBe(true);
    expect(layoutWrites).toBe(0);
    vi.advanceTimersByTime(2000);
    expect(layoutWrites).toBe(1);
    expect(layouts.layoutDirty()).toBe(false);
    dispose();
  });

  it("a layout that never reads as saved does not save over and over at once", () => {
    // Each read differs from the last save: the dirty check stays true after every save.
    let n = 0;
    layoutWrites = 0;
    const { dispose } = setup(() => [{ id: `d${n++}` } as unknown as Drawing]);
    expect(() => vi.advanceTimersByTime(5000)).not.toThrow();
    // One save a second at most (the old autosave saved again at once, nested, until the stack overflowed).
    expect(layoutWrites).toBeLessThanOrEqual(6);
    dispose();
  });
});
