import { describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import type { Drawing } from "lightweight-charts-drawing/core/types";
import type { PaneChart, TabChart } from "../tabs";

// A saved layout keeps its drawings under the ids of the tab and charts that saved it (`l:<tabId>:<symbol>`,
// `p:<paneId>:<symbol>`): the tab that opens it, whichever it is, shows them as its own.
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
vi.mock("../../../components/Dialogs", () => ({ showConfirm: vi.fn(), showChoice: vi.fn(() => () => {}) }));
const { createSavedLayouts } = await import("../saved-layouts");
const { scopeKeys, viewKeyOf } = await import("../../drawings/drawing-store");

const store = await import("../../../data/layout-store");
const kv = await import("../../../data/kv");

const { defaultLayoutSync } = await import("../../chart/layout-sync");

const SYMBOL = "NASDAQ:AAPL";
const pane = (id: string) => ({ id, symbol: SYMBOL, interval: "1D", indicators: [], session: "RTH", chartType: "candles" }) as unknown as PaneChart;
const tab = (id: string, paneId: string) =>
  ({ id, layout: "s", panes: [pane(paneId)], activePane: 0, sync: defaultLayoutSync(), numbering: 2, isChart: true }) as unknown as TabChart;

const line = (id: string) =>
  ({ id, kind: "trend-line", points: [{ time: 1, price: 10 }, { time: 2, price: 11 }], style: {} }) as unknown as Drawing;

/** Two tabs of a window (tab-1 active) and the drawing store, as a map by scope key. */
function setup() {
  const drawings = new Map<string, Drawing[]>();
  const [tabs, setTabs] = createSignal<TabChart[]>([tab("tab-1", "pane-1"), tab("tab-2", "pane-2")]);
  const [activeId, setActiveId] = createSignal("tab-1");
  const activeTab = () => tabs().find((t) => t.id === activeId())!;
  const patchActive = (patch: Partial<TabChart>) => setTabs((ts) => ts.map((t) => (t.id === activeId() ? { ...t, ...patch } : t)));
  const { layouts, dispose } = createRoot((dispose) => ({
    layouts: createSavedLayouts(
      { tabs, setTabs, activeTab, patchActive, activateTab: setActiveId } as never,
      { drawingsFor: (key) => drawings.get(key) ?? [], setSlice: (key, next) => void drawings.set(key, next) },
    ),
    dispose,
  }));
  const scopes = (tabId: string) => scopeKeys(viewKeyOf(tabs().find((t) => t.id === tabId)!.panes[0], tabId));
  const shown = (tabId: string) => scopes(tabId).flatMap((k) => drawings.get(k) ?? []).map((d) => d.id);
  const open = (tabId: string, layoutId: string) => {
    setActiveId(tabId);
    layouts.requestOpenLayout(layoutId);
    layouts.resolvePendingOpen("dontSave");
  };
  return { drawings, activeTab, setActiveId, layouts, scopes, shown, open, dispose };
}

describe("saved layout opened in another tab", () => {
  it("shows the layout's 'Sync in layout' drawings on the tab that opened it", () => {
    const t = setup();
    t.drawings.set(t.scopes("tab-1")[1], [line("dw_1")]);
    t.layouts.saveActiveLayoutAs("Mine");
    const id = t.activeTab().savedLayoutId!;
    t.open("tab-2", id);
    expect(t.activeTab().savedLayoutId).toBe(id);
    expect(t.shown("tab-2")).toEqual(["dw_1"]);
    // The layout just opened is not "changed", in either tab.
    expect(t.layouts.layoutDirty()).toBe(false);
    t.setActiveId("tab-1");
    expect(t.layouts.layoutDirty()).toBe(false);
    t.dispose();
  });

  it("saved from the second tab, it still reads as saved in the first and keeps the key format other versions read", () => {
    const t = setup();
    t.layouts.saveActiveLayoutAs("Both");
    const id = t.activeTab().savedLayoutId!;
    t.open("tab-2", id);
    t.drawings.set(t.scopes("tab-2")[1], [line("dw_2")]);
    expect(t.layouts.layoutDirty()).toBe(true);
    t.layouts.saveActiveLayout();
    expect(t.layouts.layoutDirty()).toBe(false);
    // An earlier version opens it in the tab that saved it: the keys are the live ones.
    expect(Object.keys(store.getLayout(id)!.snapshot.drawings!)).toEqual(t.scopes("tab-2"));
    // The first tab has not that drawing: changed, for that reason only.
    t.setActiveId("tab-1");
    expect(t.layouts.layoutDirty()).toBe(true);
    t.drawings.set(t.scopes("tab-1")[1], [line("dw_2")]);
    expect(t.layouts.layoutDirty()).toBe(false);
    t.dispose();
  });

  it("each tab keeps the drawings of its own charts", () => {
    const t = setup();
    t.drawings.set(t.scopes("tab-1")[0], [line("dw_1")]);
    t.layouts.saveActiveLayoutAs("Pane only");
    const id = t.activeTab().savedLayoutId!;
    // Drawn after the save, in the first tab only: opening the layout elsewhere leaves it.
    t.drawings.set(t.scopes("tab-1")[0], [line("dw_1"), line("dw_later")]);
    t.open("tab-2", id);
    expect(t.shown("tab-2")).toEqual(["dw_1"]);
    expect(t.layouts.layoutDirty()).toBe(false);
    expect(t.shown("tab-1")).toEqual(["dw_1", "dw_later"]);
    t.dispose();
  });

  it("a layout an earlier version saved (or the account sync brought) from a tab this window has not opens whole", () => {
    const t = setup();
    const saved = [{
      id: "layout-old", name: "Old", updatedAt: 1,
      snapshot: {
        layout: "s", activePane: 0, panes: [pane("pane-9-old")], sync: defaultLayoutSync(), numbering: 2,
        drawings: { [`p:pane-9-old:${SYMBOL}`]: [line("own")], [`l:tab-9-old:${SYMBOL}`]: [line("in_layout")], [SYMBOL]: [line("all")] },
      },
    }];
    kv.applyFromSync("ot:layouts", JSON.stringify(saved));
    t.open("tab-2", "layout-old");
    expect(t.shown("tab-2")).toEqual(["own", "in_layout", "all"]);
    expect(t.layouts.layoutDirty()).toBe(false);
    // Opening it writes nothing back.
    expect(JSON.parse(stored.get("ot:layouts")!)).toEqual(saved);
    t.dispose();
  });
});
