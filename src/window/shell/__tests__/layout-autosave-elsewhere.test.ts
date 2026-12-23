// A layout saved on another computer (account sync) or in another window arrives while this one shows it. A chart nobody
// touched here takes the newer save, without writing anything back; when it was changed here too, the user says which one
// to keep, and nothing is saved or taken until then.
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
type Question = { title: string; choices: { label: string; onPick: () => void }[] };
const dialogs = vi.hoisted(() => ({ showConfirm: vi.fn(), showChoice: vi.fn((_: unknown) => () => {}) }));
vi.mock("../../../components/Dialogs", () => dialogs);
const busy = vi.hoisted(() => ({ is: false, input: 0 }));
vi.mock("../user-busy", () => ({ userBusy: () => busy.is, lastUserInput: () => busy.input }));
const kv = await import("../../../data/kv");
const store = await import("../../../data/layout-store");
const { loadDrawings } = await import("../../drawings/persistence");
const { createSavedLayouts } = await import("../saved-layouts");
const { migrateTab } = await import("../tabs");

const AAPL = "NASDAQ:AAPL";
const pane = { id: "p1", symbol: AAPL, interval: "1D", indicators: [] } as unknown as PaneChart;
const line = (id: string) => ({ id, kind: "horizontal-line", points: [{ time: 1, price: 10 }], style: {} }) as unknown as Drawing;
const noDrawings = { [`p:p1:${AAPL}`]: [], [`l:t1:${AAPL}`]: [], [AAPL]: [] };

/** What the user picked last, or the question left open. */
const questions = () => dialogs.showChoice.mock.calls.map((c) => c[0] as Question);
const answer = (label: string) => questions().slice(-1)[0].choices.find((c) => c.label === label)!.onPick();

function setup(o: { saved?: PaneChart; layoutId?: string; tab?: Partial<TabChart>; others?: TabChart[]; active?: string } = {}) {
  const layoutId = o.layoutId ?? store.createLayout("Mine", { layout: "1", activePane: 0, panes: [o.saved ?? pane], drawings: noDrawings } as never).id;
  const [tabs, setTabs] = createSignal<TabChart[]>([
    { id: "t1", layout: "1", panes: [pane], activePane: 0, savedLayoutId: layoutId, savedLayoutName: "Mine", ...o.tab } as unknown as TabChart,
    ...(o.others ?? []),
  ]);
  const [activeId, setActiveId] = createSignal(o.active ?? "t1");
  const activeTab = () => tabs().find((t) => t.id === activeId())!;
  const patchActive = (p: Partial<TabChart>) => setTabs((ts) => ts.map((t) => (t.id === activeId() ? { ...t, ...p } : t)));
  // The drawing store: read again when a key changes elsewhere.
  const [rev, setRev] = createSignal(0);
  const offDrawings = kv.onExternalChangePrefix("ot:drawings:", () => setRev((n) => n + 1));
  const { dispose, layouts } = createRoot((dispose) => ({
    dispose,
    layouts: createSavedLayouts(
      { tabs, setTabs, activeTab, patchActive, activateTab: setActiveId } as never,
      { drawingsFor: (key) => (rev(), loadDrawings(key)), setSlice: (key, next) => { stored.set(`ot:drawings:${key}`, JSON.stringify(next)); setRev((n) => n + 1); } },
    ),
  }));
  vi.advanceTimersByTime(3000);
  const all = () => JSON.parse(stored.get("ot:layouts")!) as { id: string; updatedAt: number; snapshot: unknown }[];
  const savedNow = () => all().find((l) => l.id === layoutId)!.snapshot as { panes: PaneChart[]; drawings: Record<string, Drawing[]> };
  /** The layout as another computer saved it. */
  const arrives = (change: (snapshot: ReturnType<typeof savedNow>) => void) => {
    const theirs = all();
    const l = theirs.find((x) => x.id === layoutId)!;
    change(l.snapshot as ReturnType<typeof savedNow>);
    l.updatedAt += 60_000;
    kv.applyFromSync("ot:layouts", JSON.stringify(theirs));
  };
  const setInterval = (interval: string) => patchActive({ panes: [{ ...activeTab().panes[0], interval }] });
  const chart = (id = "t1") => tabs().find((t) => t.id === id)!.panes[0];
  return { layoutId, layouts, tabs, setTabs, setActiveId, savedNow, arrives, setInterval, chart, end: () => { offDrawings(); dispose(); } };
}

describe("a layout saved elsewhere while a tab shows it", () => {
  beforeEach(() => {
    stored.clear();
    dialogs.showChoice.mockClear();
    Object.assign(busy, { is: false, input: 0 });
    vi.useFakeTimers();
    store.setLayoutAutosave(true);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is taken when nothing was changed here, and nothing is written back", () => {
    const t = setup();
    const kept = { from: 5, to: 50 };
    t.setTabs((ts) => ts.map((x) => ({ ...x, panes: [{ ...x.panes[0], visibleLogicalRange: kept }] })));
    t.arrives((s) => { s.panes[0].chartType = "line"; s.panes[0].visibleLogicalRange = { from: 1, to: 9 }; });
    const theirs = stored.get("ot:layouts");
    vi.advanceTimersByTime(3000);
    expect(t.chart().chartType).toBe("line");
    // The view of a chart on the same symbol and interval stays.
    expect(t.chart().visibleLogicalRange).toEqual(kept);
    expect(t.layouts.layoutDirty()).toBe(false);
    // What the chart then writes by itself is not a change made here: two computers would answer each other for ever.
    t.setInterval("1W");
    vi.advanceTimersByTime(60_000);
    expect(stored.get("ot:layouts")).toBe(theirs);
    expect(questions()).toEqual([]);
    // A change of the user is saved.
    busy.input = Date.now();
    t.setInterval("60");
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("60");
    t.end();
  });

  it("is taken with Autosave off too", () => {
    store.setLayoutAutosave(false);
    const t = setup();
    t.arrives((s) => { s.panes[0].symbol = "NASDAQ:MSFT"; });
    vi.advanceTimersByTime(3000);
    expect(t.chart().symbol).toBe("NASDAQ:MSFT");
    // Changed here: the chart waits for a save by hand, nothing is asked.
    busy.input = Date.now();
    t.setInterval("60");
    t.arrives((s) => { s.panes[0].symbol = "NASDAQ:NVDA"; });
    vi.advanceTimersByTime(3000);
    expect(t.chart()).toMatchObject({ symbol: "NASDAQ:MSFT", interval: "60" });
    expect(questions()).toEqual([]);
    t.end();
  });

  it("waits for the end of what the user is doing", () => {
    const t = setup();
    busy.is = true;
    t.arrives((s) => { s.panes[0].symbol = "NASDAQ:MSFT"; });
    vi.advanceTimersByTime(30_000);
    expect(t.chart().symbol).toBe(AAPL);
    busy.is = false;
    vi.advanceTimersByTime(3000);
    expect(t.chart().symbol).toBe("NASDAQ:MSFT");
    t.end();
  });

  it("is taken by a tab not shown, with the layout's drawings under the tab's own ids", () => {
    const layoutId = store.createLayout("Mine", { layout: "1", activePane: 0, panes: [pane], drawings: noDrawings } as never).id;
    const other = { id: "t2", layout: "1", panes: [{ ...pane, id: "p2" }], activePane: 0 } as unknown as TabChart;
    const t = setup({ layoutId, others: [other], active: "t2" });
    // Seen in step before it was left.
    t.setActiveId("t1");
    vi.advanceTimersByTime(3000);
    t.setActiveId("t2");
    t.arrives((s) => { s.panes[0].interval = "1W"; s.drawings = { [`l:their-tab:${AAPL}`]: [line("in_layout")], [AAPL]: [line("everywhere")] }; });
    vi.advanceTimersByTime(3000);
    expect(t.chart("t1").interval).toBe("1W");
    expect(loadDrawings(`l:t1:${AAPL}`).map((x) => x.id)).toEqual(["in_layout"]);
    // The drawings synced globally come by themselves: the layout's copy, maybe older, is not put over them.
    expect(loadDrawings(AAPL)).toEqual([]);
    expect(t.chart("t2").interval).toBe("1D");
    t.end();
  });

  it("is taken after a restart, when nothing was changed here since the last step", () => {
    const before = setup();
    const tab = JSON.parse(JSON.stringify(before.tabs()[0]));
    before.end();
    before.arrives((s) => { s.panes[0].interval = "1W"; });
    expect(migrateTab(tab).layoutStep).toEqual(tab.layoutStep);
    const t = setup({ layoutId: before.layoutId, tab });
    expect(t.chart().interval).toBe("1W");
    t.end();
  });

  it("asks once when the chart was changed here too; cancelled, neither is touched until a save by hand", () => {
    const t = setup();
    t.setInterval("60");
    t.arrives((s) => { s.panes[0].interval = "1W"; });
    vi.advanceTimersByTime(3000);
    expect(questions()).toHaveLength(1);
    // Left without an answer: changes go on here and there, nothing is saved, taken or asked again.
    t.setInterval("5");
    vi.advanceTimersByTime(10_000);
    t.arrives((s) => { s.panes[0].interval = "1M"; });
    vi.advanceTimersByTime(10_000);
    expect(t.savedNow().panes[0].interval).toBe("1M");
    expect(t.chart().interval).toBe("5");
    expect(questions()).toHaveLength(1);
    t.layouts.saveActiveLayout();
    expect(t.savedNow().panes[0].interval).toBe("5");
    // Autosave goes on.
    t.setInterval("15");
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("15");
    t.end();
  });

  it("keeps the chart or takes the newer layout, as answered", () => {
    const t = setup();
    t.setInterval("60");
    t.arrives((s) => { s.panes[0].interval = "1W"; });
    vi.advanceTimersByTime(3000);
    answer("Keep the current chart");
    expect(t.savedNow().panes[0].interval).toBe("60");
    busy.input = Date.now();
    t.setInterval("5");
    t.arrives((s) => { s.panes[0].interval = "1M"; });
    vi.advanceTimersByTime(3000);
    expect(questions()).toHaveLength(2);
    answer("Open the newer layout");
    expect(t.chart().interval).toBe("1M");
    vi.advanceTimersByTime(60_000);
    expect(t.savedNow().panes[0].interval).toBe("1M");
    expect(questions()).toHaveLength(2);
    t.end();
  });

  it("a tab an earlier version kept, not known to be the older one: asks before the first save", () => {
    const t = setup({ saved: { ...pane, interval: "1W" } as PaneChart });
    expect(t.savedNow().panes[0].interval).toBe("1W");
    expect(questions()).toEqual([]);
    t.setInterval("60");
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().panes[0].interval).toBe("1W");
    expect(questions()).toHaveLength(1);
    t.end();
  });

  it("a tab of this window saving the layout is not 'elsewhere': its other tab stays as it is", () => {
    const layoutId = store.createLayout("Mine", { layout: "1", activePane: 0, panes: [pane], drawings: noDrawings } as never).id;
    const other = { id: "t2", layout: "1", panes: [{ ...pane, id: "p2" }], activePane: 0, savedLayoutId: layoutId } as unknown as TabChart;
    const t = setup({ layoutId, others: [other] });
    t.setInterval("60");
    vi.advanceTimersByTime(5000);
    expect(t.savedNow().panes[0].interval).toBe("60");
    expect(t.chart("t2").interval).toBe("1D");
    // Shown, it is not saved over the layout either.
    t.setActiveId("t2");
    vi.advanceTimersByTime(5000);
    expect(t.savedNow().panes[0].interval).toBe("60");
    t.end();
  });

  it("a drawing that comes from elsewhere is not a change made here", () => {
    const t = setup();
    kv.applyFromSync(`ot:drawings:${AAPL}`, JSON.stringify([line("theirs")]));
    t.arrives((s) => { s.panes[0].interval = "1W"; s.drawings[AAPL] = [line("theirs")]; });
    vi.advanceTimersByTime(3000);
    expect(t.chart().interval).toBe("1W");
    // The layout first, the drawing after it.
    t.arrives((s) => { s.panes[0].interval = "1M"; s.drawings[AAPL] = [line("theirs"), line("theirs2")]; });
    vi.advanceTimersByTime(3000);
    kv.applyFromSync(`ot:drawings:${AAPL}`, JSON.stringify([line("theirs"), line("theirs2")]));
    vi.advanceTimersByTime(3000);
    expect(t.chart().interval).toBe("1M");
    expect(t.savedNow().drawings[AAPL].map((x) => x.id)).toEqual(["theirs", "theirs2"]);
    expect(t.layouts.layoutDirty()).toBe(false);
    expect(questions()).toEqual([]);
    t.end();
  });

  it("still saves the chart when only its drawings changed elsewhere", () => {
    const t = setup();
    kv.applyFromSync(`ot:drawings:${AAPL}`, JSON.stringify([line("other_window")]));
    vi.advanceTimersByTime(3000);
    expect(t.savedNow().drawings[AAPL].map((x) => x.id)).toEqual(["other_window"]);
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
