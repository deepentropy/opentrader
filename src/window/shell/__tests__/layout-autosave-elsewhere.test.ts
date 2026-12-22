// A layout saved on another computer (account sync) or in another window arrives while this one shows it with Autosave
// on. A chart nobody touched here is not saved over the newer save; a change made here still is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import type { Drawing } from "lightweight-charts-drawing/core/types";
import type { PaneChart, TabChart } from "../tabs";

// The browser build: effects run (the server build Node resolves to never runs them).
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
const kv = await import("../../../data/kv");
const store = await import("../../../data/layout-store");
const { loadDrawings } = await import("../../drawings/persistence");
const { createSavedLayouts } = await import("../saved-layouts");

const AAPL = "NASDAQ:AAPL";
const pane = { id: "p1", symbol: AAPL, interval: "1D", indicators: [] } as unknown as PaneChart;
const line = (id: string) => ({ id, kind: "horizontal-line", points: [{ time: 1, price: 10 }], style: {} }) as unknown as Drawing;
const noDrawings = { [`p:p1:${AAPL}`]: [], [`l:t1:${AAPL}`]: [], [AAPL]: [] };

function setup(saved: PaneChart = pane) {
  const layout = store.createLayout("Mine", { layout: "1", activePane: 0, panes: [saved], drawings: noDrawings } as never);
  const [tabs, setTabs] = createSignal<TabChart[]>([{ id: "t1", layout: "1", panes: [pane], activePane: 0, savedLayoutId: layout.id, savedLayoutName: "Mine" } as unknown as TabChart]);
  const patchActive = (p: Partial<TabChart>) => setTabs((ts) => [{ ...ts[0], ...p }]);
  // The drawing store: read again when a key changes elsewhere.
  const [rev, setRev] = createSignal(0);
  const { dispose, layouts } = createRoot((dispose) => ({
    dispose,
    layouts: createSavedLayouts(
      { tabs, setTabs, activeTab: () => tabs()[0], patchActive, activateTab: () => {} } as never,
      { drawingsFor: (key) => (rev(), loadDrawings(key)), setSlice: () => {} },
    ),
  }));
  const offDrawings = kv.onExternalChangePrefix("ot:drawings:", () => setRev((n) => n + 1));
  vi.advanceTimersByTime(3000);
  const all = () => JSON.parse(stored.get("ot:layouts")!) as { id: string; updatedAt: number; snapshot: unknown }[];
  const savedNow = () => all().find((l) => l.id === layout.id)!.snapshot as { panes: PaneChart[]; drawings: Record<string, Drawing[]> };
  /** The layout as another computer saved it. */
  const arrives = (change: (snapshot: ReturnType<typeof savedNow>) => void) => {
    const theirs = all();
    const l = theirs.find((x) => x.id === layout.id)!;
    change(l.snapshot as ReturnType<typeof savedNow>);
    l.updatedAt += 60_000;
    kv.applyFromSync("ot:layouts", JSON.stringify(theirs));
  };
  const setInterval = (interval: string) => patchActive({ panes: [{ ...tabs()[0].panes[0], interval }] });
  return { layouts, tabs, savedNow, arrives, setInterval, end: () => { offDrawings(); dispose(); } };
}

describe("autosave and a layout saved elsewhere", () => {
  beforeEach(() => {
    stored.clear();
    vi.useFakeTimers();
    store.setLayoutAutosave(true);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the other computer's save when nothing was changed here", () => {
    const t = setup();
    t.arrives((s) => { s.panes[0].symbol = "NASDAQ:MSFT"; });
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].symbol).toBe("NASDAQ:MSFT");
    // This chart is left as it is, and reads as changed.
    expect(t.tabs()[0].panes[0].symbol).toBe(AAPL);
    expect(t.layouts.layoutDirty()).toBe(true);
    t.end();
  });

  it("keeps it too when a drawing of the other computer came with it", () => {
    const t = setup();
    kv.applyFromSync(`ot:drawings:${AAPL}`, JSON.stringify([line("theirs")]));
    t.arrives((s) => { s.panes[0].interval = "1W"; s.drawings[AAPL] = [line("theirs")]; });
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("1W");
    // The layout first, the drawing after it.
    kv.applyFromSync(`ot:drawings:${AAPL}`, JSON.stringify([line("theirs"), line("theirs2")]));
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("1W");
    t.end();
  });

  it("keeps it after a restart on the older chart", () => {
    const t = setup({ ...pane, interval: "1W" } as PaneChart);
    expect(t.savedNow().panes[0].interval).toBe("1W");
    // The first change made here is saved.
    t.setInterval("60");
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("60");
    t.end();
  });

  it("saves a change made here, before or after the other save arrives", () => {
    const t = setup();
    t.setInterval("60");
    t.arrives((s) => { s.panes[0].interval = "1W"; });
    expect(t.tabs()[0].panes[0].interval).toBe("60");
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("60");
    t.arrives((s) => { s.panes[0].interval = "1W"; });
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("1W");
    t.setInterval("5");
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("5");
    t.end();
  });

  it("still saves the chart when only its drawings changed elsewhere", () => {
    const t = setup();
    kv.applyFromSync(`ot:drawings:${AAPL}`, JSON.stringify([line("other_window")]));
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().drawings[AAPL].map((d) => d.id)).toEqual(["other_window"]);
    t.end();
  });

  it("saves the changes made here once Autosave is turned on", () => {
    store.setLayoutAutosave(false);
    const t = setup();
    t.setInterval("60");
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("1D");
    store.setLayoutAutosave(true);
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("60");
    t.end();
  });
});
