/*
 * The charts of a screen tab (the Scalping Desk's chart windows) are charts of the tab itself: one entry of the tab's
 * `panes` per chart of a chart window (one per cell of its layout). A chart there is then a chart tab's chart (its intervals, chart types, indicators and
 * drawings, saved and undone the same way), and the app's chart actions (the interval and chart type menus, the
 * indicators dialog, the symbol search) act on the one in focus, the tab's active pane. The app hands the screen its
 * chart tools; the screen says which panes it keeps.
 */
import { createSignal, type Component } from "solid-js";
import type { PaneChart, TabChart } from "../shell/tabs";
import type { ChartEdits } from "../shell/chart-edits";
import type { DrawingStore } from "../drawings/drawing-store";
import type { CursorMode } from "../../data/drawing-toolbar";
import type { LayoutId } from "../chart/layouts";

/** What the app gives every chart it draws, a chart tab's or a screen's. */
export type ScreenChartTools = {
  theme: "dark" | "light";
  timeZone: string;
  timeZoneLabel: string;
  chartEdits: ChartEdits;
  drawingStore: DrawingStore;
  indicatorsHidden: boolean;
  indicatorsLocked: boolean;
  armedTool: string | null;
  cursorMode: CursorMode;
  armedGlyph: string | undefined;
  magnet: boolean;
  magnetMode: "weak" | "strong";
  magnetSnapsToIndicators: boolean;
  stayMode: boolean;
  onDisarm: () => void;
  selectedDrawingId: string | null;
  selectedDrawingIds: string[];
  setSelectedDrawingId: (id: string | null) => void;
  toggleSelectedDrawing: (id: string) => void;
  /** The legend's symbol and interval, clicked: the app's symbol search and interval dialog, for the chart in focus. */
  onChangeSymbol: () => void;
  onChangeInterval: () => void;
  onSetInterval: (interval: string) => void;
  onChangeCompareSymbol: (tabId: string, paneIndex: number, id: string) => void;
};

export type ScreenCharts = {
  tools: ScreenChartTools;
  /** A chart's toolbar: the chart tabs' intervals, chart types and indicators button, for `pane` (focused first), and
   *  the layout setup of the window's charts (`layout`, picked: `onLayout`). */
  Toolbar: Component<{ pane: PaneChart; layout: LayoutId; onLayout: (layout: LayoutId) => void }>;
  /** The chart tabs' drawing panel. */
  DrawingBar: Component<{ collapsed: boolean }>;
  /** Change a screen tab's charts, which of them is in focus, and its screen, in one step. */
  update: (tabId: string, patch: Partial<Pick<TabChart, "panes" | "activePane" | "screen">>) => void;
};

/** A screen's chart is in focus: the app's chart shortcuts (drawing tools, intervals typed, Delete, undo) reach it. */
const [focused, setFocused] = createSignal(false);
export const screenChartFocused = focused;
export const setScreenChartFocused = setFocused;

/** A chart window, as `claimPanes` sees it: the pane it shows, and what a new pane of its own starts with. */
export type PaneClaim = { id: string; pane?: string; symbol: string; interval: string };

/**
 * The tab's panes for its chart windows, in the windows' order: each keeps its pane; one without (a new window) or
 * sharing another's (a duplicate) gets a new pane, a copy of the pane it named when there is one. The panes no window
 * shows go, but a tab keeps one pane (the app reads `panes[0]`). `assign`: the windows given a new pane.
 */
export function claimPanes(
  panes: readonly PaneChart[],
  activePane: number,
  windows: readonly PaneClaim[],
  fresh: (seed: { symbol: string; interval: string }) => PaneChart,
  newId: () => string,
): { panes: PaneChart[]; activePane: number; assign: Record<string, string>; changed: boolean } {
  const byId = new Map(panes.map((p) => [p.id, p]));
  const seen = new Set<string>();
  const next: PaneChart[] = [];
  const assign: Record<string, string> = {};
  for (const w of windows) {
    const own = w.pane ? byId.get(w.pane) : undefined;
    if (own && !seen.has(own.id)) {
      seen.add(own.id);
      next.push(own);
      continue;
    }
    const pane: PaneChart = own
      ? { ...(JSON.parse(JSON.stringify(own)) as PaneChart), id: newId(), visibleLogicalRange: undefined }
      : fresh({ symbol: w.symbol, interval: w.interval });
    seen.add(pane.id);
    assign[w.id] = pane.id;
    next.push(pane);
  }
  if (!next.length && panes.length) next.push(panes[0]);
  const activeId = panes[activePane]?.id;
  const at = next.findIndex((p) => p.id === activeId);
  const changed = next.length !== panes.length || next.some((p, i) => p !== panes[i]);
  return { panes: next, activePane: at < 0 ? 0 : at, assign, changed };
}
