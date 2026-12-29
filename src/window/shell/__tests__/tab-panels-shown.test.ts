import { describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";
import type { TabChart, TabPanels } from "../tabs";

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

// The panels' stores: a signal each.
vi.mock("../../../data/screener-store", async () => {
  const { createSignal } = await import("solid-js");
  const [open, setOpen] = createSignal(false);
  const [placement, setPlacement] = createSignal("right");
  return { screenerPanel: { open, setOpen, placement, setPlacement, collapsed: () => false, toggle: () => setOpen(!open()) } };
});
vi.mock("../../../data/trade-journal", async () => {
  const { createSignal } = await import("solid-js");
  const [open, setOpen] = createSignal(false);
  return { tradeJournal: { open, setOpen } };
});
vi.mock("../../../data/assistant/panel", () => ({ assistantPanel: { open: () => false, collapsed: () => false, toggle: () => {} } }));
vi.mock("../../../data/watchlist-store", async () => {
  const { createSignal } = await import("solid-js");
  const [activeId, setActive] = createSignal("main");
  return { watchlistStore: { activeId, setActive } };
});

const { screenerPanel } = await import("../../../data/screener-store");
const { watchlistStore } = await import("../../../data/watchlist-store");
const { onRailTabSelect, activeRailTab } = await import("../app-dialogs");
const { createMaximizedTabs, createTabPanels, railButtonPressed, screenerDockedAt, shownPanels } = await import("../tab-panels");

const tab = (id: string, over: Partial<TabChart> = {}) => ({ id, layout: "1", panes: [], activePane: 0, ...over }) as unknown as TabChart;

/** A window's tabs, as far as the panels read them. */
function windowTabs(first: TabChart[], activeId: string) {
  const [tabs, setTabs] = createSignal(first);
  const [activeTabId, activateTab] = createSignal(activeId);
  return {
    tabs,
    setTabs,
    activeTabId,
    activateTab,
    activeTab: () => tabs().find((t) => t.id === activeTabId()) ?? tabs()[0],
    tabById: () => new Map(tabs().map((t) => [t.id, t] as const)),
    patchTab: (id: string, patch: Partial<TabChart>) => setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...patch } : t))),
    newScreenTab: vi.fn(),
  };
}

describe("the panels of each tab", () => {
  it("the shown tab keeps its panels and its watchlist, a tab switch shows the next tab's", () => {
    const alerts: TabPanels = { rail: "alerts", screener: true, editor: false, journal: false };
    const t = windowTabs([tab("a", { panels: alerts, watchlist: "tech" }), tab("b")], "a");
    // Effects run once the root is set up: the checks run outside it.
    const dispose = createRoot((d) => {
      createTabPanels(t as never);
      return d;
    });
    // The window opens on its tab's panels and list.
    expect(shownPanels()).toEqual(alerts);
    expect(watchlistStore.activeId()).toBe("tech");

    // A tab without panels of its own (a new tab) shows the watchlist only, and keeps the list shown.
    t.activateTab("b");
    expect(shownPanels()).toEqual({ rail: "base", screener: false, editor: false, journal: false });
    expect(watchlistStore.activeId()).toBe("tech");

    // What is opened there is that tab's alone.
    onRailTabSelect("object-tree");
    watchlistStore.setActive("energy");
    expect(t.activeTab().panels?.rail).toBe("object-tree");
    expect(t.activeTab().watchlist).toBe("energy");
    t.activateTab("a");
    expect(activeRailTab()).toBe("alerts");
    expect(screenerDockedAt("right")).toBe(true);
    expect(railButtonPressed("screener-dialog-button")).toBe(true);
    expect(watchlistStore.activeId()).toBe("tech");
    expect(t.tabs().map((x) => x.watchlist)).toEqual(["tech", "energy"]);
    dispose();
  });

  it("the screener in its own window is no tab's: a tab switch leaves it as it is", () => {
    const t = windowTabs([tab("a", { panels: { rail: null, screener: true, editor: false, journal: false } }), tab("b")], "b");
    screenerPanel.setOpen(false);
    (screenerPanel as unknown as { setPlacement: (p: string) => void }).setPlacement("window");
    const dispose = createRoot((d) => {
      createTabPanels(t as never);
      return d;
    });
    t.activateTab("a");
    expect(screenerPanel.open()).toBe(false);
    expect(screenerDockedAt("right")).toBe(false);
    dispose();
  });

  it("Open in a tab closes the screener panel", () => {
    const t = windowTabs([tab("a")], "a");
    screenerPanel.setOpen(true);
    createRoot((d) => {
      createTabPanels(t as never).openScreenerTab();
      d();
    });
    expect(screenerPanel.open()).toBe(false);
    expect(t.newScreenTab).toHaveBeenCalledWith("screener");
  });
});

describe("a chart maximized over its layout", () => {
  it("is kept per tab, and ends with a layout change of that tab or with the tab", () => {
    const t = windowTabs([tab("a"), tab("b")], "a");
    const { m, dispose } = createRoot((d) => ({ m: createMaximizedTabs(t), dispose: d }));
    m.toggleMaximize();
    expect(m.maximized()).toBe(true);
    // The other tab is not; coming back finds it maximized.
    t.activateTab("b");
    expect(m.maximized()).toBe(false);
    m.toggleMaximize();
    t.activateTab("a");
    expect(m.maximized()).toBe(true);
    // A patch that is not a layout change keeps it.
    t.patchTab("a", { activePane: 1 });
    expect(m.tabMaximized("a")).toBe(true);
    t.patchTab("a", { layout: "2h" as TabChart["layout"] });
    expect(m.tabMaximized("a")).toBe(false);
    expect(m.tabMaximized("b")).toBe(true);
    // A closed tab is forgotten.
    t.setTabs((ts) => ts.filter((x) => x.id !== "b"));
    expect(m.tabMaximized("b")).toBe(false);
    dispose();
  });
});
