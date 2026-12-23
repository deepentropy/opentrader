/*
 * App events: the window-wide messages between the shell, the charts and the
 * panels, with their payload types in one place.
 *
 * They ride on window CustomEvents under the same names as before, so a
 * listener on `window` (the tab link relay, the debug-port test scripts) still
 * sees them. A request answered synchronously ("chart-goto-query") works as
 * dispatch is synchronous: the receiver fills the payload in place.
 */
import type { WallDate, WallTime } from "../window/chart/day-key";
import type { GotoQuery } from "../window/chart/goto-query";
import type { ScaleMenuPatch } from "../window/header/chart-settings";
import type { DialogTab } from "../window/chart/IndicatorSettingsDialog";
import type { DrawingKind } from "lightweight-charts-drawing/core/types";
import type { SessionId } from "./datafeed";
import type { ClipboardSource } from "../window/drawings/clipboard";

/** A source a new study is calculated on: its id, its title (menus), the pane group and scale a study drawn
 *  over it takes (absent: the price pane / the default scale). */
export type ChildStudyParent = { id: string; title: string; paneGroup?: string; scale?: string };

/** Payload of "chart-open-alert-dialog": a rule to edit, or the source and
 *  price of a new one. */
export type OpenAlertDialogDetail = {
  editId?: string;
  symbol?: string;
  price?: number;
  indicatorId?: string;
  /** New alert on a compared symbol of the chart (its full name): the source. */
  compareSymbol?: string;
  drawingId?: string;
};

/** Payload of "chart-add-to-layout": the source and where it sits on its
 *  chart (study / compared-symbol menu "Add this … to every chart of the layout"). */
export type AddToLayoutDetail = {
  source: ClipboardSource;
  place: { main: boolean; paneIndex?: number; asCompare?: boolean };
};

/** Payload of "drawing-place-at-cursor": the toolbar asks the pane under the
 *  pointer to place a drawing there; the pane that does sets `handled`. */
export type PlaceAtCursorDetail = { kind: DrawingKind; handled: boolean };

/** Every app event and its payload (`undefined` = no payload). */
export interface AppEvents {
  // ── Data ──────────────────────────────────────────────────────────────
  /** Every chart refetches its bars (ADJ toggle, data basis change). */
  "chart-reload-data": undefined;
  /** The dividend adjustment flag changed (bottom bar ADJ button). */
  "adjusted-changed": undefined;
  /** Imported series were stored, replaced or removed (their names, upper-case), here or in another window. */
  "local-series-changed": { names: string[] };

  // ── Shell requests from a chart or a panel ───────────────────────────
  "chart-open-settings": { tab?: string } | undefined;
  "chart-save-template": undefined;
  "chart-apply-template": { name: string };
  "chart-remove-template": { name: string };
  "chart-clear-indicators": undefined;
  "chart-open-panel": { id: string };
  "chart-open-alert-dialog": OpenAlertDialogDetail | undefined;
  "chart-patch-scale-settings": { patch: ScaleMenuPatch };
  "chart-set-session": { id: SessionId };
  "chart-set-timezone": { label: string };
  /** The Indicators dialog; `parent` = a study / compared symbol the picked study is calculated on ("Add
   *  indicator/strategy on …"). */
  "chart-open-indicators": { parent?: ChildStudyParent } | undefined;
  /** Main series / compared symbol menu "Symbol info…": the dialog on that symbol. */
  "chart-open-symbol-info": { symbol: string };
  /** Study / compared-symbol menu "Add this … to every chart of the layout" (the
   *  focused chart's source to every other chart of the layout). */
  "chart-add-to-layout": AddToLayoutDetail;
  /** Chart menu "Use these indicators on every chart of the layout". */
  "chart-apply-studies-to-layout": undefined;
  /** Chart menu "Paste" / Ctrl+V of a copied study or compared symbol. */
  "chart-paste-source": undefined;
  /** Chart menu "Move chart" > Forward / Back (the focused chart). */
  "chart-move-in-layout": { back: boolean };

  // ── Requests to the active chart ─────────────────────────────────────
  "chart-open-study-settings": { id: string; tab?: DialogTab };
  "chart-zoom": { dir: "in" | "out" };
  "chart-scale": { mode: "invert" | "log" | "percent" };
  "chart-snapshot": { action?: "copy" | "download" | "open" };
  "chart-reset": undefined;
  "chart-reset-time": undefined;
  "chart-goto-realtime": undefined;
  "chart-goto-first": undefined;
  "chart-scroll-start": { dir: -1 | 1; mode: "bar" | "smooth" };
  "chart-scroll-stop": undefined;
  /** Bottom-bar date-range tab ("1D" … "All"). */
  "chart-set-range": { span: string };
  /** Go to dialog, Date tab (wall-clock date in the chart time zone). */
  "chart-goto-date": { date: WallDate; minutes: number };
  /** Go to dialog, Custom range tab. */
  "chart-goto-range": { from: WallTime; to: WallTime };
  /** Trade journal: frame [from, to] (UTC s) on the active chart, once its
   *  symbol / interval change has loaded; then start Bar Replay at `replayAt`.
   *  `done`: called once the chart is framed (or Bar Replay started). */
  /** Frames [from, to] (UNIX seconds) on the active chart once its data is in, or on the chart at `paneIndex` of the
   *  shown tab (a symbol note's charts put back, #301); `series` ("symbol|interval"): once that series is shown. */
  "chart-show-range": { from: number; to: number; replayAt?: number; done?: () => void; paneIndex?: number; series?: string };
  /** Asks the shown tab's charts for their visible time spans (UNIX seconds of the first and last visible bars), by
   *  chart index; answered synchronously. */
  "chart-view-query": { ranges: Record<number, { from: number; to: number }> };
  /** Go to dialog opening: the active chart fills the query in place. */
  "chart-goto-query": GotoQuery;

  // ── Sync between the charts of a layout, and linked tabs ─────────────
  "chart-sync-crosshair": { time: number | null; price?: number | null; sourceId: number; relayed?: boolean };
  /** `future`: share of the driving pane's width after its newest bar (0 = none). */
  "chart-sync-range": { from: number; to: number; future?: number; sourceId: number };
  "chart-sync-time": { time: number; sourceId: number };
  "chart-link-range": { from: number; to: number; future?: number };
  "chart-link-time": { time: number };

  /** A tab took a newer save of its layout, made elsewhere: its charts are not the ones its undo steps were made on. */
  "layout-taken": { tabId: string };

  // ── Studies and the Object tree ──────────────────────────────────────
  "strategy-report-updated": { chartId: string; key: string };
  "oakscript-script-updated": { scriptId: string; structural: boolean };
  "oakscript-open-script": { scriptId: string };
  /** A script's source was saved outside the editor (a coding agent): an open editor shows it. */
  "oakscript-source-changed": { scriptId: string; source: string };
  "chart-tree-toggle-hide": { id: string };
  "chart-tree-remove": { id: string };
  "chart-tree-move": { id: string; target: string; below: boolean };
  "chart-select-study": { id: string };
  "chart-move-study": { id: string; where: "above" | "below" };

  // ── Drawings ─────────────────────────────────────────────────────────
  "select-drawing-tool": { toolId: string };
  "drawing-gesture-end": undefined;
  "drawing-nudge": { dx: number; dy: number };
  "drawing-place-at-cursor": PlaceAtCursorDetail;

  // ── Watchlist ────────────────────────────────────────────────────────
  "watchlist-navigate": { dir: number };
  /** A symbol's notes in the Details panel; `write`: the cursor in the box to write one (the default). */
  "wl-open-note": { write?: boolean } | undefined;
}

export type AppEventName = keyof AppEvents;

type EmitArgs<K extends AppEventName> = undefined extends AppEvents[K]
  ? [detail?: AppEvents[K]]
  : [detail: AppEvents[K]];

/** Send an app event (synchronous: every listener has run on return). */
export function emitAppEvent<K extends AppEventName>(type: K, ...args: EmitArgs<K>): void {
  const detail = args[0];
  window.dispatchEvent(new CustomEvent(type, detail === undefined ? undefined : { detail }));
}

/** Listen to an app event; returns the unsubscribe function (hand it to
 *  `onCleanup` in a component). A payload-less event gives `undefined`. */
export function onAppEvent<K extends AppEventName>(
  type: K,
  fn: (detail: AppEvents[K]) => void,
  options?: AddEventListenerOptions,
): () => void {
  const handler = (e: Event) => fn(((e as CustomEvent).detail ?? undefined) as AppEvents[K]);
  window.addEventListener(type, handler, options);
  return () => window.removeEventListener(type, handler, options);
}
