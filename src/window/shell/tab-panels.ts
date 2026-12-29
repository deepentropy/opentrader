/*
 * What each tab shows around its charts, kept per tab (the reference app): its panels (the right rail's page, the
 * screener, the script editor, the trade journal), its watchlist, and its chart maximized over the layout. The shown
 * ones are read from and written to the panels' own stores; the tab keeps them and a tab switch shows the next
 * tab's. Also the rail buttons that open a panel instead of a rail page, and where the screener is docked.
 * Created once by App, under its owner (the effects live with it).
 */
import { createEffect, createMemo, createSignal, on, untrack } from "solid-js";
import { assistantPanel } from "../../data/assistant/panel";
import { screenerPanel } from "../../data/screener-store";
import { tradeJournal } from "../../data/trade-journal";
import { watchlistStore } from "../../data/watchlist-store";
import { activeRailTab, oakPanelOpen, setActiveRailTab, setOakPanelOpen } from "./app-dialogs";
import type { AppTabs } from "./app-tabs";
import { DEFAULT_PANELS, type TabPanels } from "./tabs";

/** The shown tab's panels, read from their stores. */
export const shownPanels = (): TabPanels => ({
  rail: activeRailTab(),
  screener: screenerPanel.open(),
  editor: oakPanelOpen(),
  journal: tradeJournal.open(),
});
/** Show a tab's panels (a tab switch). The screener in its own window is not a tab's: it stays as it is. */
export const showPanels = (p: TabPanels): void => {
  setActiveRailTab(p.rail);
  if (screenerPanel.placement() !== "window" && screenerPanel.open() !== p.screener) screenerPanel.setOpen(p.screener);
  if (oakPanelOpen() !== p.editor) setOakPanelOpen(p.editor);
  if (tradeJournal.open() !== p.journal) tradeJournal.setOpen(p.journal, false);
};

/** A rail button of a panel that is not a rail page (screener, trade journal, AI assistant) reads pressed while its
 *  panel is open. */
export const railButtonPressed = (id: string): boolean =>
  (id === "screener-dialog-button" && screenerPanel.open()) ||
  (id === "trade-journal-button" && tradeJournal.open()) ||
  (id === "assistant-button" && assistantPanel.open());
/** …and collapsed while its panel is folded. */
export const railButtonCollapsed = (id: string): boolean =>
  (id === "screener-dialog-button" && screenerPanel.collapsed()) || (id === "assistant-button" && assistantPanel.collapsed());

/** The screener is shown as a panel of the layout: under the chart, or as the split view at its right. */
export const screenerDockedAt = (dock: "bottom" | "right"): boolean => screenerPanel.open() && screenerPanel.placement() === dock;

/** Keeps the panels and the watchlist of each tab. */
export function createTabPanels(t: Pick<AppTabs, "activeTab" | "activeTabId" | "tabById" | "patchTab" | "newScreenTab">) {
  const { activeTab, activeTabId, tabById, patchTab } = t;

  // Panels are per tab (the reference app): the shown ones are kept in the active tab, a tab switch shows the next
  // tab's (a new tab's: the watchlist only). A tab saved before has none: the panels stay as they were.
  const startPanels = activeTab().panels;
  if (startPanels) showPanels(startPanels);
  createEffect(() => {
    const p = shownPanels();
    untrack(() => {
      const tab = activeTab();
      if (JSON.stringify(tab.panels) !== JSON.stringify(p)) patchTab(tab.id, { panels: p });
    });
  });
  createEffect(on(activeTabId, (id) => showPanels(tabById().get(id)?.panels ?? DEFAULT_PANELS), { defer: true }));

  // The shown watchlist is per tab too (the reference app, #387): kept in the active tab, a tab switch shows the next
  // tab's. A new tab, or one saved before, keeps the list shown when it opens.
  const startList = activeTab().watchlist;
  if (startList) watchlistStore.setActive(startList);
  createEffect(() => {
    const id = watchlistStore.activeId();
    untrack(() => {
      const tab = activeTab();
      if (id && tab.watchlist !== id) patchTab(tab.id, { watchlist: id });
    });
  });
  createEffect(on(activeTabId, (id) => {
    const list = tabById().get(id)?.watchlist;
    if (list) watchlistStore.setActive(list);
  }, { defer: true }));

  return {
    /** The screener panel's "Open in a tab": the panel closes, the window's screener tab shows the screener. */
    openScreenerTab: () => {
      screenerPanel.setOpen(false);
      t.newScreenTab("screener");
    },
  };
}

/**
 * "Maximize chart": enlarge the focused pane over the rest of the layout (bottom-bar layoutFullscreen / Alt+Enter).
 * Each tab keeps its own, as the reference's tabs do (#420): leaving a tab and coming back finds the chart still
 * maximized. Like the reference it lives for the session only (not saved with the layout) and a layout change in
 * that tab ends it.
 */
export function createMaximizedTabs(t: Pick<AppTabs, "tabs" | "activeTabId">) {
  const { tabs, activeTabId } = t;
  const [maximizedTabs, setMaximizedTabs] = createSignal<ReadonlySet<string>>(new Set());
  const tabMaximized = (tabId: string) => maximizedTabs().has(tabId);
  const maximized = () => tabMaximized(activeTabId());
  const setTabMaximized = (tabId: string, on: boolean) =>
    setMaximizedTabs((s) => {
      if (s.has(tabId) === on) return s;
      const next = new Set(s);
      if (on) next.add(tabId);
      else next.delete(tabId);
      return next;
    });
  // Keyed on the layout id per tab, not on tabs(): every tab patch (focusing a
  // pane, a scroll anchor, a symbol) would otherwise un-maximize.
  const tabLayouts = createMemo(
    () => new Map(tabs().map((tab) => [tab.id, tab.layout] as const)),
    undefined,
    { equals: (a, b) => a.size === b.size && [...a].every(([id, l]) => b.get(id) === l) },
  );
  createEffect(
    on(tabLayouts, (now, before) => {
      for (const id of maximizedTabs()) {
        if (!now.has(id) || (before && before.get(id) !== now.get(id))) setTabMaximized(id, false);
      }
    }),
  );
  return {
    /** The shown tab's chart is maximized. */
    maximized,
    tabMaximized,
    toggleMaximize: () => setTabMaximized(activeTabId(), !maximized()),
  };
}
