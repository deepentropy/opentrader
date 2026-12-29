import { beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import type { PaneChart, TabChart } from "../tabs";

vi.stubGlobal("window", new EventTarget());
const stored = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() {
    return stored.size;
  },
});
vi.mock("../../../components/Dialogs", () => ({ showConfirm: vi.fn() }));
const { createUndoHistory } = await import("../undo-history");
const { createChartEdits } = await import("../chart-edits");
const { FIXED_RANGE_VP_TOOL_ROW } = await import("../../chart/indicators/registry");

const chart = (indicators: string[]) => ({ symbol: "NASDAQ:AAPL", interval: "1D", indicators }) as unknown as PaneChart;

/** Tabs "t1", "t2"… of the charts given, the first one shown. */
function setup(all: PaneChart[][]) {
  const [tabs, setTabs] = createSignal<TabChart[]>(all.map((panes, i) => ({ id: `t${i + 1}`, panes, activePane: 0 }) as unknown as TabChart));
  const tabOf = (id: string) => tabs().find((t) => t.id === id);
  const patchTab = (id: string, patch: Partial<TabChart>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  let edits!: ReturnType<typeof createChartEdits>;
  const undo = createUndoHistory((e, side) => edits.applyUndoEntry(e, side));
  edits = createChartEdits(
    { tabs, tabOf, patchTab, activeTab: () => tabs()[0], activePaneState: () => tabs()[0].panes[0], patchActivePane: () => {} },
    undo,
    { drawingKeyFor: () => "", drawingsFor: () => [], splitView: () => [], restoreSlice: () => {} } as never,
  );
  const studies = (tab: string, pane = 0) => tabOf(tab)!.panes[pane].indicators;
  return { edits, undo, studies, setTabs };
}

describe("adding a study gives its instance id", () => {
  beforeEach(() => stored.clear());

  it("the id put on the focused chart: the type's own, then numbered", () =>
    createRoot((dispose) => {
      const { edits, studies } = setup([[chart(["volume"])]]);
      expect(edits.addIndicator("rsi")).toBe("rsi");
      expect(edits.addIndicator("rsi")).toBe("rsi#2");
      expect(edits.addIndicator("volume", undefined, { confirm: false })).toBe("volume#2");
      expect(studies("t1")).toEqual(["volume", "rsi", "rsi#2", "volume#2"]);
      dispose();
    }));

  it("on another tab's focused chart, whichever tab is shown", () =>
    createRoot((dispose) => {
      const { edits, studies, setTabs } = setup([[chart([])], [chart(["rsi"]), chart(["rsi", "rsi#2"])]]);
      setTabs((ts) => ts.map((t) => (t.id === "t2" ? { ...t, activePane: 1 } : t)));
      expect(edits.addStudyTo("t2", "rsi")).toBe("rsi#3");
      expect(studies("t2", 1)).toEqual(["rsi", "rsi#2", "rsi#3"]);
      expect(studies("t2", 0)).toEqual(["rsi"]);
      expect(studies("t1")).toEqual([]);
      dispose();
    }));

  it("an id an undo step still holds is not given again", () =>
    createRoot((dispose) => {
      const { edits, undo, studies } = setup([[chart(["rsi"])]]);
      edits.removeIndicatorFromPane("t1", 0, "rsi");
      const id = edits.addIndicator("rsi");
      expect(id).toBe("rsi#2");
      expect(studies("t1")).toEqual([id]);
      // The step that added it takes that instance off again.
      undo.undo();
      expect(studies("t1")).toEqual([]);
      dispose();
    }));

  it("none when nothing is added: no such tab, the row that picks a drawing tool, a strategy that cannot be read", () =>
    createRoot((dispose) => {
      const { edits, studies } = setup([[chart(["volume"])]]);
      expect(edits.addStudyTo("gone", "rsi")).toBeUndefined();
      expect(edits.addIndicator(FIXED_RANGE_VP_TOOL_ROW)).toBeUndefined();
      expect(edits.addIndicator("strategy:user:unknown")).toBeUndefined();
      expect(studies("t1")).toEqual(["volume"]);
      dispose();
    }));
});
