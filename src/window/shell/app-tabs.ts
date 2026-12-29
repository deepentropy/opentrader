/*
 * The window's tabs: the tab list and the active tab (saved per window), the
 * tab grids kept mounted, the patch helpers on a tab and its panes, the
 * tab's Sync in layout toggles, and the tab operations of the tab strip, its
 * menu and the shell hotkeys (new, duplicate, close, reopen, pin, reorder,
 * move to another window, reload).
 *
 * Each tab is an independent chart (symbol/interval/chartType/layout/
 * indicators); the per-chart state lives inside the active tab's FOCUSED pane
 * (`activePaneState`). Per-window: detached windows scope their own tab
 * storage by window label and open seeded from the handoff payload the detach
 * left behind. Created once by App, under its owner (the save effect and the
 * mounted-grid effect live with it).
 */
import { createEffect, createMemo, createSignal, untrack } from "solid-js";
import { getAllWebviewWindows, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  activePaneOf,
  clampMoveIndex,
  fullSymbolFor,
  insertPosition,
  loadTabs,
  makeTab,
  markEditedPanes,
  newPaneId,
  newTabId,
  reviveStudies,
  saveTabs,
  type PaneChart,
  type TabChart,
} from "./tabs";
import { cloneScreen, newScreen, type ScreenKind, type ScreenTab } from "../screens/screen-tab";
import { popClosed, pushClosed } from "./closed-stack";
import { findStripAt, reopenTabIn, screenToClient, sendTabTo } from "./shell-bus";
import {
  closeCurrentWindow,
  detachTabToWindow,
  isTauri,
  markClosingAfterMove,
  reopenClosedWindow,
  takeDetachPayload,
} from "./window-bridge";
import { bindLayoutSync, rememberCrosshair, type LayoutSyncKey } from "../chart/layout-sync";
import { isEconomicSymbol, isFullSymbol, tickCount, toFullSymbol } from "../../data/datafeed";
import { chartTypeAllowed, chartTypeInstead } from "../chart/chart-types";
import { migrateDrawingKey } from "../drawings/persistence";
import { setSelectedDrawingId } from "../drawings/drawing-selection";
import { embedConfig } from "../../embed/config";
import { embedSeedTab } from "../../embed/seed";
import { chartLinkUrl } from "../../data/chart-link";
import { trackScreenShown, trackTabCreated } from "../../data/screen-telemetry";

export function createAppTabs(windowLabel: string) {
  // An embedded chart (#338) opens on the chart its settings describe.
  const embed = embedConfig();
  const initial = loadTabs(windowLabel, embed ? embedSeedTab(embed) : takeDetachPayload(windowLabel));
  const [tabs, setTabs] = createSignal<TabChart[]>(initial.tabs);
  const [activeTabId, setActiveTabId] = createSignal<string>(initial.activeId);
  const activeTab = () => tabs().find((t) => t.id === activeTabId()) ?? tabs()[0];
  createEffect(() => saveTabs(windowLabel, tabs(), activeTabId()));
  // Usage statistics of the tabs in beta: which are looked at.
  createEffect(() => {
    const tab = activeTab();
    if (tab?.lab) trackScreenShown("script_lab");
    else if (tab?.screen && tab.screen.kind !== "screener") trackScreenShown(tab.screen.kind);
  });
  // Tabs whose chart grid is mounted. A tab mounts the first time it is shown
  // and then stays mounted while hidden (every tab page stays alive and a
  // background tab loads on its first display), so a later switch only
  // shows it. Closed tabs drop out.
  const [mountedTabs, setMountedTabs] = createSignal<Set<string>>(new Set([initial.activeId]));
  createEffect(() => {
    const id = activeTabId();
    const ids = new Set(tabs().map((t) => t.id));
    const cur = untrack(mountedTabs);
    if (cur.has(id) && [...cur].every((x) => ids.has(x))) return;
    setMountedTabs(new Set([...cur].filter((x) => ids.has(x)).concat(id)));
  });
  const tabById = createMemo(() => new Map(tabs().map((t) => [t.id, t] as const)));
  // An editor tab (#325) and a screen tab draw no chart: they have no grid.
  const gridTabIds = createMemo(() => tabs().filter((t) => !t.editor && !t.screen && mountedTabs().has(t.id)).map((t) => t.id));

  /** Patch one tab's (tab-level) state. */
  function patchTab(id: string, patch: Partial<TabChart>) {
    setTabs(tabs().map((t) => {
      if (t.id !== id) return t;
      // An edit of a chart's own content (not a template / layout change)
      // makes it a chart saved even while hidden.
      const panes = patch.panes && patch.layout === undefined ? markEditedPanes(t.panes, patch.panes) : patch.panes;
      return panes ? { ...t, ...patch, panes } : { ...t, ...patch };
    }));
  }
  /** Patch the active tab's (tab-level) state. */
  function patchActive(patch: Partial<TabChart>) {
    patchTab(activeTabId(), patch);
  }

  /** Patch the active pane of the active tab. */
  function patchActivePane(patch: Partial<PaneChart>) {
    const tab = activeTab();
    const i = tab.activePane;
    patchActive({ panes: tab.panes.map((p, idx) => (idx === i ? { ...p, ...patch } : p)) });
  }

  /** Patch EVERY pane of the active tab (used by Sync-in-layout broadcasts). */
  function patchAllPanes(patch: Partial<PaneChart>) {
    const tab = activeTab();
    patchActive({ panes: tab.panes.map((p) => ({ ...p, ...patch })) });
  }
  /** Symbol / Interval sync in layout: the focused chart and the charts of
   *  its syncing group (no group = the charts without one). */
  function patchSyncGroupPanes(patch: Partial<PaneChart>) {
    const tab = activeTab();
    const g = tab.panes[tab.activePane]?.linkGroup;
    patchActive({ panes: tab.panes.map((p, i) => (i === tab.activePane || p.linkGroup === g ? { ...p, ...patch } : p)) });
  }

  // Active-pane-backed accessor. Each multi-chart layout cell is its own
  // independent chart; the header / right-rail / drawing tools act on the
  // FOCUSED pane (`activePane`). `layout` and pane-focus stay tab-level.
  const activePaneState = () => activePaneOf(activeTab());
  // The per-pane callbacks name their tab: every opened tab keeps its grid
  // mounted, so a pane writes into its own tab, shown or not.
  const tabOf = (tabId: string) => tabs().find((t) => t.id === tabId);
  // Focus a pane (clicking / interacting with a cell). Guarded so acting
  // within the already-focused pane doesn't rewrite + persist the tab on every
  // click. Selection clearing is handled by the drawing store's key effect.
  const setActivePaneIndex = (i: number) => {
    if (activeTab().activePane !== i) patchActive({ activePane: i });
  };

  // ── Sync in layout (per tab, saved per layout) ─────────────────────────
  const layoutSync = () => activeTab().sync;
  const toggleLayoutSync = (key: LayoutSyncKey) => {
    const next = { ...layoutSync(), [key]: !layoutSync()[key] };
    patchActive({ sync: next });
    // Symbol / Interval sync turned on: every syncing group takes the value
    // of its focused chart, else of its first chart.
    if ((key === "symbol" || key === "interval") && next[key]) {
      const tab = activeTab();
      const ref = new Map<number | undefined, string>();
      const active = tab.panes[tab.activePane];
      if (active) ref.set(active.linkGroup, active[key]);
      for (const p of tab.panes) if (!ref.has(p.linkGroup)) ref.set(p.linkGroup, p[key]);
      patchActive({ panes: tab.panes.map((p) => (p[key] === ref.get(p.linkGroup) ? p : { ...p, [key]: ref.get(p.linkGroup) })) });
    }
    if (key === "crosshair") rememberCrosshair(next.crosshair);
  };
  bindLayoutSync(layoutSync, toggleLayoutSync);

  // A close-only symbol (an economic series) and one-tick bars draw a
  // single-value type, tick bars no price-move type (#376): a pane on another
  // type takes one it can draw, and gets its own type back with the next
  // symbol or interval that draws it (the reference app's style recovery).
  function followCloseOnlyTypes() {
    createEffect(() => {
      for (const t of tabs()) {
        let changed = false;
        const panes = t.panes.map((p) => {
          const closeOnly = isEconomicSymbol(p.symbol);
          const ticks = tickCount(p.interval);
          // The type it had before, once the chart draws it again (1T → 10T: candles back).
          if (p.styleToRecover && chartTypeAllowed(p.styleToRecover, closeOnly, ticks)) {
            changed = true;
            const { styleToRecover, ...rest } = p;
            return { ...rest, chartType: styleToRecover };
          }
          const instead = chartTypeInstead(p.chartType, closeOnly, ticks);
          if (!instead) return p;
          changed = true;
          return { ...p, chartType: instead, styleToRecover: p.styleToRecover ?? p.chartType };
        });
        if (changed) untrack(() => patchTab(t.id, { panes }));
      }
    });
  }

  // Symbols saved as bare tickers (before panes kept "EXCHANGE:TICKER") get
  // their primary listing once, in every tab (incl. compare lists); their
  // drawings move to the full-name keys first so nothing is lost. App starts
  // it once, where its effect sits among the others.
  function migrateBareSymbols() {
    createEffect(() => {
      const bare = new Set<string>();
      for (const t of tabs()) {
        for (const p of t.panes) {
          if (p.symbol && !isFullSymbol(p.symbol)) bare.add(p.symbol);
          for (const c of p.compare ?? []) if (!isFullSymbol(c.symbol)) bare.add(c.symbol);
        }
      }
      if (bare.size === 0) return;
      void Promise.allSettled([...bare].map(async (b) => [b, await toFullSymbol(b)] as const)).then((rs) => {
        const full = new Map(rs.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])));
        if (full.size === 0) return;
        const fix = (s: string) => full.get(s) ?? s;
        for (const t of tabs()) {
          for (const p of t.panes) {
            const to = full.get(p.symbol);
            if (!to) continue;
            migrateDrawingKey(p.symbol, to);
            migrateDrawingKey(`l:${t.id}:${p.symbol}`, `l:${t.id}:${to}`);
            migrateDrawingKey(`p:${p.id}:${p.symbol}`, `p:${p.id}:${to}`);
          }
        }
        setTabs(
          tabs().map((t) =>
            t.panes.some((p) => full.has(p.symbol) || p.compare?.some((c) => full.has(c.symbol)))
              ? { ...t, panes: t.panes.map((p) => ({ ...p, symbol: fix(p.symbol), compare: p.compare?.map((c) => ({ ...c, symbol: fix(c.symbol) })) })) }
              : t,
          ),
        );
      });
    });
  }

  // ── Tab operations ─────────────────────────────────────────────────────
  function activateTab(id: string) {
    if (id === activeTabId()) return;
    setActiveTabId(id);
    setSelectedDrawingId(null);
  }
  function newTab() {
    const t = makeTab();
    setTabs([...tabs(), t]);
    activateTab(t.id);
  }
  /** "Open editor ▸ New tab" (#325): an OakScript editor tab linked to chart tab `chartTab`, after it, shown. */
  function newEditorTab(chartTab: string) {
    const t: TabChart = { ...makeTab({ isChart: false }), editor: { chartTab } };
    const arr = tabs().slice();
    arr.splice(insertPosition(arr, false, arr.findIndex((x) => x.id === chartTab) + 1), 0, t);
    setTabs(arr);
    activateTab(t.id);
  }
  /** A Script Lab tab (#444, the "+" menu): one chart on the focused chart's symbol and interval, no study yet, with the editor
   *  beside it; after the active tab, shown. */
  function newLabTab() {
    const from = activePaneState();
    const t: TabChart = {
      ...makeTab({ layout: "s", symbol: from.symbol, interval: from.interval, session: from.session, indicators: [] }),
      lab: {},
    };
    trackTabCreated("script_lab");
    const arr = tabs().slice();
    arr.splice(insertPosition(arr, false, arr.findIndex((x) => x.id === activeTabId()) + 1), 0, t);
    setTabs(arr);
    activateTab(t.id);
  }
  /** A Scalping Desk, Themes or Stock Screener tab (the "+" menu): a screen tab of `kind`, after the active tab, shown.
   *  The screener has one screen for the app: the window's screener tab is shown when it has one. */
  function newScreenTab(kind: ScreenKind) {
    const open = kind === "screener" ? tabs().find((x) => x.screen?.kind === "screener") : undefined;
    if (open) return activateTab(open.id);
    const t: TabChart = { ...makeTab({ isChart: false }), screen: newScreen(kind) };
    if (kind !== "screener") trackTabCreated(kind);
    const arr = tabs().slice();
    arr.splice(insertPosition(arr, false, arr.findIndex((x) => x.id === activeTabId()) + 1), 0, t);
    setTabs(arr);
    activateTab(t.id);
  }
  /** A screen tab's own state, replaced (its view writes what it keeps). */
  function patchScreen(id: string, screen: ScreenTab) {
    if (tabOf(id)?.screen) patchTab(id, { screen });
  }
  /** The editor tab goes back in place (#325, "Open editor ▸ In-place"): it closes, not kept for "Reopen closed tab",
   *  and its chart tab is shown. */
  function closeEditorTab(id: string) {
    const tab = tabOf(id);
    if (!tab?.editor) return;
    const next = tabs().filter((t) => t.id !== id);
    // No chart left in the window: the editor goes under a new one.
    if (!next.some((t) => !t.editor)) next.push(makeTab());
    const chart = next.find((t) => t.id === tab.editor!.chartTab) ?? next.find((t) => !t.editor) ?? next[0];
    setTabs(next);
    activateTab(chart.id);
  }
  function duplicateTab(id: string) {
    const src = tabs().find((t) => t.id === id);
    // An editor tab is not copied: one editor per chart.
    if (!src || src.editor) return;
    const clone: TabChart = {
      id: newTabId(),
      layout: src.layout,
      activePane: src.activePane,
      panes: src.panes.map((p) => ({ ...p, id: newPaneId(), indicators: [...p.indicators] })),
      hiddenPanes: src.hiddenPanes?.map((p) => ({ ...p, id: newPaneId(), indicators: [...p.indicators] })),
      numbering: src.numbering,
      isChart: src.isChart,
      sync: { ...src.sync },
      layoutSizes: src.layoutSizes,
      lab: src.lab && { ...src.lab },
      screen: src.screen && cloneScreen(src.screen),
    };
    const arr = tabs().slice();
    // An unpinned copy goes after the pinned block.
    arr.splice(insertPosition(arr, false, arr.findIndex((t) => t.id === id) + 1), 0, clone);
    setTabs(arr);
    activateTab(clone.id);
  }
  /** Record a tab closed by the user for "Reopen closed tab" (undo stack). */
  function recordClosedTab(tab: TabChart, position: number) {
    pushClosed({ kind: "tab", win: windowLabel, position, active: tab.id === activeTabId(), tab });
  }
  /** Insert a tab (reopened, or merged in from another window) at `index`,
   *  keeping its id unless this window already has it. */
  function insertTab(tab: TabChart, index: number, active: boolean) {
    const arr = tabs().slice();
    // Closed before one of its scripts was deleted: that script's studies don't come back.
    const charts = (panes: PaneChart[]) => panes.map((p) => ({ ...p, ...reviveStudies(p) }));
    tab = { ...tab, panes: charts(tab.panes), hiddenPanes: tab.hiddenPanes && charts(tab.hiddenPanes) };
    const t = arr.some((x) => x.id === tab.id) ? { ...tab, id: newTabId() } : tab;
    arr.splice(insertPosition(arr, !!t.pinned, index), 0, t);
    setTabs(arr);
    if (active) activateTab(t.id);
    if (isTauri()) void getCurrentWebviewWindow().setFocus().catch(() => undefined);
  }
  /** "Reopen closed tab / window" (main menu, Ctrl+Shift+T): the newest
   *  closed tab comes back in its own window (nothing opens when that window
   *  is gone); a closed window opens again with its tabs. */
  async function reopenClosed() {
    const e = popClosed();
    if (!e) return;
    if (e.kind === "window") return reopenClosedWindow(e);
    if (e.win === windowLabel) return insertTab(e.tab, e.position, e.active);
    if (!isTauri()) return;
    const open = (await getAllWebviewWindows()).map((w) => w.label);
    if (open.includes(e.win)) reopenTabIn(e.win, e.tab, e.position, e.active);
  }
  /** Tab strip index for a drop at this screen point, when it is on this
   *  window's strip (merge target test, shell-bus). */
  function stripIndexAt(sx: number, sy: number): number | null {
    const strip = document.querySelector<HTMLElement>(".tabs");
    if (!strip) return null;
    const { x, y } = screenToClient(sx, sy);
    const r = strip.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    let index = 0;
    for (const t of tabs()) {
      const el = document.getElementById(t.id);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      if (x > b.left + b.width / 2) index++;
    }
    return index;
  }
  /** Drop of a dragged tab outside this window: if it lands on another
   *  window's tab strip, move the tab there. The main window
   *  keeps at least one tab. Returns true when the tab moved. */
  async function dropTabOnWindow(id: string, sx: number, sy: number): Promise<boolean> {
    const tab = tabs().find((t) => t.id === id);
    if (!tab || tab.editor || (tabs().length <= 1 && windowLabel === "main")) return false;
    const hit = await findStripAt(sx, sy);
    if (!hit || hit.label === windowLabel) return false;
    if (!(await sendTabTo(hit.label, tab, hit.index))) return false;
    const arr = tabs();
    if (arr.length <= 1) {
      markClosingAfterMove();
      closeCurrentWindow();
      return true;
    }
    const idx = arr.findIndex((t) => t.id === id);
    const next = arr.filter((t) => t.id !== id);
    setTabs(next);
    if (activeTabId() === id) activateTab(next[Math.min(idx, next.length - 1)].id);
    return true;
  }

  function closeTab(id: string) {
    const arr = tabs();
    if (arr.length <= 1) {
      // Closing the last tab of a detached window closes the window (recorded
      // as a closed window); the main window always keeps at least one tab.
      if (windowLabel !== "main") closeCurrentWindow();
      return;
    }
    const idx = arr.findIndex((t) => t.id === id);
    if (idx >= 0) recordClosedTab(arr[idx], idx);
    const next = arr.filter((t) => t.id !== id);
    setTabs(next);
    // A close for a tab no longer in the list (a click on a tab bar an interrupted update left behind) shows the first.
    if (activeTabId() === id) activateTab(next[idx < 0 ? 0 : Math.min(idx, next.length - 1)].id);
  }
  /** Tear a tab off into a new window, then drop it from this one. No-ops (stays
   *  put) outside Tauri or when it's the only tab. */
  function detachTab(id: string, screenX: number, screenY: number) {
    const arr = tabs();
    if (arr.length <= 1) return;
    const tab = arr.find((t) => t.id === id);
    // An editor tab stays in the window of its chart (#325).
    if (!tab || tab.editor || !detachTabToWindow(tab, screenX, screenY)) return;
    const idx = arr.findIndex((t) => t.id === id);
    const next = arr.filter((t) => t.id !== id);
    setTabs(next);
    if (activeTabId() === id) activateTab(next[Math.min(idx, next.length - 1)].id);
  }
  /** Record tabs closed together, right to left with their indexes, so
   *  reopening one by one puts each back at its place. */
  function recordClosedTabs(ids: Set<string>) {
    const arr = tabs();
    for (let i = arr.length - 1; i >= 0; i--) if (ids.has(arr[i].id)) recordClosedTab(arr[i], i);
  }
  // Pinned tabs survive "Close other tabs" and "Close tabs to the right".
  function closeOthers(id: string) {
    const keep = tabs().filter((t) => t.pinned || t.id === id);
    if (!keep.some((t) => t.id === id) || keep.length === tabs().length) return;
    recordClosedTabs(new Set(tabs().filter((t) => !keep.includes(t)).map((t) => t.id)));
    setTabs(keep);
    activateTab(id);
  }
  function closeToRight(id: string) {
    const arr = tabs();
    const idx = arr.findIndex((t) => t.id === id);
    const firstUnpinned = arr.findIndex((t) => !t.pinned);
    if (idx < 0 || firstUnpinned === -1) return;
    const next = idx >= firstUnpinned ? arr.slice(0, idx + 1) : arr.filter((t) => t.pinned);
    recordClosedTabs(new Set(arr.filter((t) => !next.includes(t)).map((t) => t.id)));
    setTabs(next);
    if (!next.some((t) => t.id === activeTabId())) activateTab(id);
  }
  function reorderTab(from: number, to: number) {
    const arr = tabs().slice();
    const target = clampMoveIndex(arr, from, to);
    const [t] = arr.splice(from, 1);
    arr.splice(target, 0, t);
    setTabs(arr);
  }
  /** "Pin tab" / "Unpin tab": a pinned tab
   *  moves to the end of the pinned block, an unpinned one to just after it. */
  function togglePinTab(id: string) {
    const arr = tabs().slice();
    const idx = arr.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const pinned = !arr[idx].pinned;
    const firstUnpinned = arr.findIndex((t) => !t.pinned);
    arr[idx] = { ...arr[idx], pinned: pinned || undefined };
    const normalized = pinned ? firstUnpinned : firstUnpinned - 1;
    if (idx !== normalized) {
      const newIndex = firstUnpinned !== -1 ? (pinned ? firstUnpinned : normalized) : pinned ? 0 : arr.length - 1;
      const [t] = arr.splice(idx, 1);
      arr.splice(newIndex, 0, t);
    }
    setTabs(arr);
  }
  /** "Reload tab" (Ctrl+R): the tab's charts are built again with fresh
   *  data. A hidden tab unmounts and loads again on its next display. */
  function reloadTab(id: string) {
    setMountedTabs((cur) => new Set([...cur].filter((x) => x !== id)));
    if (id === activeTabId()) queueMicrotask(() => setMountedTabs((cur) => new Set([...cur, id])));
  }
  /** "Developer tools" (tab menu with Shift held): this window's devtools. */
  function openDevTools() {
    if (!isTauri()) return;
    void import("../../bindings").then(({ commands }) => commands.openDevtools()).catch(() => undefined);
  }
  function copyTabSymbol(id: string) {
    const t = tabs().find((x) => x.id === id);
    if (t) navigator.clipboard?.writeText(fullSymbolFor(activePaneOf(t).symbol)).catch(() => undefined);
  }
  /** Tab menu "Copy link" (#350): the web link of the tab's focused chart, its symbol and interval. */
  function copyTabLink(id: string) {
    const t = tabs().find((x) => x.id === id);
    if (!t) return;
    const p = activePaneOf(t);
    navigator.clipboard?.writeText(chartLinkUrl({ symbol: fullSymbolFor(p.symbol), interval: p.interval })).catch(() => undefined);
  }

  return {
    tabs,
    setTabs,
    activeTabId,
    activeTab,
    mountedTabs,
    tabById,
    gridTabIds,
    patchTab,
    patchActive,
    patchActivePane,
    patchAllPanes,
    patchSyncGroupPanes,
    activePaneState,
    tabOf,
    setActivePaneIndex,
    layoutSync,
    migrateBareSymbols,
    followCloseOnlyTypes,
    activateTab,
    newTab,
    newEditorTab,
    newLabTab,
    newScreenTab,
    patchScreen,
    closeEditorTab,
    duplicateTab,
    insertTab,
    reopenClosed,
    stripIndexAt,
    dropTabOnWindow,
    closeTab,
    detachTab,
    closeOthers,
    closeToRight,
    reorderTab,
    togglePinTab,
    reloadTab,
    openDevTools,
    copyTabSymbol,
    copyTabLink,
  };
}

export type AppTabs = ReturnType<typeof createAppTabs>;
