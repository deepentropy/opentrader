/*
 * Multi-tab shell state — each tab is an independent chart view holding its own
 * symbol / interval / chart-type / layout / indicators. Ported from the
 * reference mock's per-tab maps (App-owned chartTypes/layouts/indicators keyed
 * by tab id), collapsed here into one self-contained TabChart record per tab.
 *
 * Electron-only bits from the mock (detach-to-new-window, IPC initial tabs,
 * live per-tab snapshot prices, link channels, title customization) are NOT
 * modelled — see the gap notes in the program memory.
 */
import { isScaleKey, type ScaleKey } from "../chart/scales/scale-layout";
import { DEFAULT_LAYOUT, LAYOUT_NUMBERING, LAYOUT_SPECS, renumberCharts, type LayoutId } from "../chart/layouts";
import type { SavedReplay } from "../../data/replay";
import { CHART_TYPE_IDS, DEFAULT_CHART_TYPE, type ChartTypeId } from "../chart/chart-types";
import type { SavedView } from "../chart/saved-view";
import { SYMBOLS } from "../../data/symbol-search";
import type { LinkChannels, LinkColor, TabLink } from "./tab-linking";
import { linkGroup, setLinkGroup } from "../../data/link-groups";
import { defaultLayoutSync, reviveLayoutSync, type LayoutSyncState } from "../chart/layout-sync";
import { sizingFits, type LayoutExpr, type Sizing } from "../chart/layout-sizes";
import { cloneDraft, loadChartSettingsDefaults, reviveDraft, SETTINGS_FINGERPRINT, SETTINGS_REV, type Draft } from "../header/chart-settings";
import type { SessionId } from "../../data/datafeed";
import type { IndicatorStyleOverrides } from "../chart/indicators/indicator-layer";
import type { IndicatorOptions } from "../chart/indicators/indicator-options";
import { currentStudies } from "../chart/indicators/retired-ids";
import { revivePaneSizes, type PaneSizes } from "../chart/pane-sizes";
import { scriptIdOfStudy, withoutDeletedScripts } from "../chart/indicators/script-studies";
import { COMPARE_COLORS, reviveCompareStyle, type CompareStyleState } from "../chart/compare/compare-style";
import { reviveScreen, type ScreenTab } from "../screens/screen-tab";
import { reviveLayoutStep, type LayoutStep } from "./layout-step";
import { exchangeOf } from "../../data/symbol-name";

/** A study's persisted overrides — the inputs + plot styles the user set in the
 *  indicator Settings dialog. Keyed by indicator registry id on the pane. */
export type PaneIndicatorSettings = {
  inputs?: Record<string, unknown>;
  styles?: IndicatorStyleOverrides;
  /** Style-tab output / input options + Visibility tab (indicator-options.ts). */
  options?: IndicatorOptions;
  /** Hidden with its eye (legend, Object tree). Absent = shown. */
  hidden?: boolean;
};

/** Restore a persisted pane's `settings` only if its fingerprint matches the
 *  current form structure (else drop both). Re-stamps with the current
 *  fingerprint so a later save round-trips cleanly. Shared by migrateTab and
 *  the saved-layout restore path in App. */
export function revivePaneSettings(
  raw: { settings?: unknown; settingsFp?: unknown; settingsRev?: unknown },
): Pick<PaneChart, "settings" | "settingsFp" | "settingsRev"> {
  const settings = reviveDraft(raw.settings, raw.settingsFp, raw.settingsRev);
  // Always return ALL keys (undefined when dropped) so a `{ ...p, ...revive }`
  // spread overwrites — never leaves a stale draft behind.
  return settings
    ? { settings, settingsFp: SETTINGS_FINGERPRINT, settingsRev: SETTINGS_REV }
    : { settings: undefined, settingsFp: undefined, settingsRev: undefined };
}

/** Where a compared symbol is drawn (Compare dialog row buttons):
 *  "percent" = Same % scale (the main price scale, switched to Percent),
 *  "scale" = New price scale, "pane" = New pane. */
/** Where a compared symbol is drawn: over the series on its scale ("Same % scale"), on a scale of its own ("New
 *  price scale"), over the series without a scale ("No scale"), or in a pane ("New pane", or a pane it joined). */
export type ComparePlacement = "percent" | "scale" | "none" | "pane";
export const COMPARE_PLACEMENTS: ReadonlySet<ComparePlacement> = new Set(["percent", "scale", "none", "pane"]);

/** One compared symbol of a pane (header "Compare symbols"). */
export type CompareEntry = {
  /** Stable id (legend row, settings dialog, drawings owner). */
  id: string;
  /** Full name "EXCHANGE:TICKER". */
  symbol: string;
  placement: ComparePlacement;
  /** Line colour given at add time (add order), the Line style's factory colour. */
  color: string;
  /** Legend eye. */
  hidden?: boolean;
  style: CompareStyleState;
  /** In a pane: the pane group it joined ("Move to ▸ Existing pane", a study's pane); unset = a pane of its own. */
  group?: string;
  /** In a pane: the scale it is pinned to (scale-layout.ts key) or none; unset = the chart's scales side. */
  paneScale?: ScaleKey | "none";
  /** "New price scale": the scale it was given (scale-layout.ts key); unset = one is given on the chart. */
  scale?: ScaleKey;
};

/** A change of one compared symbol (legend eye, settings, Move to, Pin to scale). */
export type ComparePatch = {
  hidden?: boolean;
  symbol?: string;
  style?: CompareStyleState;
  placement?: ComparePlacement;
  group?: string;
  paneScale?: ScaleKey | "none";
  scale?: ScaleKey;
};

export function newCompareId(): string {
  return `cmp-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Persisted compare list → entries. Entries saved as a bare symbol string
 *  (before per-symbol settings) become "Same % scale" entries, the default
 *  add of the Compare dialog. */
export function reviveCompare(raw: unknown): CompareEntry[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: CompareEntry[] = [];
  raw.forEach((r: unknown, i) => {
    const fallbackColor = COMPARE_COLORS[i % COMPARE_COLORS.length];
    if (typeof r === "string") {
      if (r) out.push({ id: newCompareId(), symbol: r, placement: "percent", color: fallbackColor, style: reviveCompareStyle(undefined, fallbackColor) });
      return;
    }
    if (!r || typeof r !== "object") return;
    const e = r as Partial<CompareEntry>;
    if (typeof e.symbol !== "string" || !e.symbol) return;
    const color = typeof e.color === "string" ? e.color : fallbackColor;
    out.push({
      id: typeof e.id === "string" ? e.id : newCompareId(),
      symbol: e.symbol,
      placement: e.placement && COMPARE_PLACEMENTS.has(e.placement) ? e.placement : "percent",
      color,
      hidden: e.hidden === true ? true : undefined,
      style: reviveCompareStyle(e.style, color),
      ...(typeof e.group === "string" && e.group ? { group: e.group } : {}),
      ...(e.paneScale === "none" || isScaleKey(e.paneScale) ? { paneScale: e.paneScale } : {}),
      ...(isScaleKey(e.scale) ? { scale: e.scale } : {}),
    });
  });
  return out.length ? out : undefined;
}

/** One chart pane inside a tab's layout — its own symbol / interval / chart-type
 *  / indicators, so every cell of a multi-pane layout is a fully independent
 *  chart (each pane has its own symbol). */
export type PaneChart = {
  /** Stable per-pane id — survives layout reconcile and persistence, so
   *  drawings can be scoped to a single pane ("No sync" mode). Cloned panes
   *  (splits) get a fresh id; persisted panes keep theirs. */
  id: string;
  symbol: string;
  interval: string;
  chartType: ChartTypeId;
  /** Chart type the pane had before a close-only symbol (an economic series)
   *  switched it to a single-value style; given back on the next symbol with
   *  OHLC bars. */
  styleToRecover?: ChartTypeId;
  /** Bottom-bar session: regular (09:30–16:00 ET) vs extended hours. Only
   *  affects intraday frames; daily+ ignore it. Defaults to RTH. */
  session: SessionId;
  indicators: string[];
  /** Compared symbols of this pane (header "Compare symbols"), in add order. */
  compare?: CompareEntry[];
  /** Stacking order of the panes (study and compared-symbol ids, `_series`
   *  = the price pane; top to bottom). Ids not listed follow, the price pane
   *  first when not listed; absent = the price pane, the studies in list
   *  order, then compared symbols. */
  paneOrder?: string[];
  /** Pane group of the study pane the main series was dragged into (it
   *  shares that pane, on its own scale); absent = a pane of its own. */
  seriesPane?: string;
  /** Sizes and collapsed states of the panes, by the source ids each pane holds (pane-sizes.ts); absent = the
   *  chart's default sizes. */
  paneSizes?: PaneSizes;
  /** Scale the main series is pinned to (series menu "Pin to scale": scale-layout.ts key or "none"); absent = the
   *  chart's scales side. */
  seriesScale?: ScaleKey | "none";
  /** Drawing order of the sources (main series `_series`, study and
   *  compared-symbol ids), front first: the Object tree order. Ids not
   *  listed go behind the listed ones; absent = the main series in front,
   *  then the studies in list order, then the compared symbols. */
  sourceOrder?: string[];
  /** Chart syncing group in its layout (legend "Symbol/interval chart
   *  syncing": 0..4 = the group icons); with Symbol / Interval sync on, a
   *  change reaches only the charts of the same group. Absent = no group
   *  (the charts without a group sync together). */
  linkGroup?: number;
  /** Per-indicator settings overrides (Settings dialog → Inputs/Style), keyed by
   *  indicator registry id. Persisted so a study's inputs/colours survive
   *  reloads and ride along in saved layouts. Absent = registry defaults. */
  indicatorSettings?: Record<string, PaneIndicatorSettings>;
  /** Per-pane chart Settings (the dialog's committed draft). Persisted, but
   *  guarded by `settingsFp`: the draft is keyed by TAB_FORMS row index (not
   *  stable across versions), so a draft whose fingerprint no longer matches the
   *  running build is dropped on load rather than mis-applied. "Apply to all"
   *  copies one pane's settings onto every pane. */
  settings?: Draft;
  /** Fingerprint of the TAB_FORMS structure this `settings` draft was written
   *  under. Must equal `SETTINGS_FINGERPRINT` to restore (see reviveDraft). */
  settingsFp?: string;
  /** Value revision of `settings` (SETTINGS_REV when written; absent = 1).
   *  Older drafts are upgraded once on load (see migrateDraft). */
  settingsRev?: number;
  /** Last visible logical range (bar-index based) the user scrolled/zoomed to.
   *  Persisted so switching tabs — and reloading the window — restores the
   *  anchored view instead of snapping to the latest bar. Ignored on restore
   *  when out of bounds for the loaded bar count (e.g. a shorter-history
   *  symbol), in which case the default framing is used. */
  visibleLogicalRange?: SavedView;
  /** A chart added by a larger template opens at the active chart's bar
   *  spacing and right offset (bars from the last bar to the right edge), as
   *  the reference app copies them to a new chart; dropped once the chart
   *  saves a view of its own. */
  initialScale?: { barSpacing: number; rightOffset: number };
  /** Main series hidden with the legend eye (series `visible` property,
   *  saved with the chart). Absent = shown. */
  seriesHidden?: boolean;
  /** Indicators legend collapsed with its toggler (the studies' rows hidden,
   *  their count shown), saved with the chart. Absent = open. */
  indicatorsLegendCollapsed?: boolean;
  /** `false` on a chart created as a copy of the focused one to fill a larger
   *  template, until it gets a study, a compared symbol, a drawing or a
   *  syncing group of its own: such a chart is not saved while a smaller
   *  template hides it (see `TabChart.hiddenPanes`). Absent = saved. */
  savedWhenHidden?: false;
};

export type TabChart = {
  id: string;
  /** Multi-chart template — drives how many panes the tab holds. */
  layout: LayoutId;
  /** Index into `panes` of the focused pane (the one the header / right-rail /
   *  drawing tools act on). */
  activePane: number;
  /** One entry per cell of `layout` (kept in sync by `reconcilePanes`). */
  panes: PaneChart[];
  /** Charts beyond the template's count, in chart order: a smaller template
   *  hides them, a larger one shows them again before any new chart is made. */
  hiddenPanes?: PaneChart[];
  /** Chart numbering revision `panes` is stored in (LAYOUT_NUMBERING). */
  numbering: number;
  /** Charts render a symbol; non-chart tabs (future) would render other views. */
  isChart: boolean;
  /** Tab-syncing link colour; absent = unlinked. The channels belong to the
   *  colour's group (data/link-groups.ts). */
  link?: TabLink;
  /** "Sync in layout" toggles of this tab (saved per layout). */
  sync: LayoutSyncState;
  /** Chart sizes set with the splitters, per layout template (a template
   *  keeps its sizes while another one is shown). Absent = equal sizes. */
  layoutSizes?: LayoutSizes;
  /** Pinned ("Pin tab"): kept in the block at the left of the strip, no
   *  close button, spared by "Close other tabs" / "Close tabs to the right". */
  pinned?: boolean;
  /** Id of the saved layout this tab was loaded from / last saved to (see
   *  data/layout-store.ts). Absent = an unsaved ("Untitled") chart. */
  savedLayoutId?: string;
  /** Cached display name of `savedLayoutId` — shown in the header save badge
   *  without a store lookup. Kept in sync on save / open / rename. */
  savedLayoutName?: string;
  /** What the tab and its saved layout held when they were last in step (layout-step.ts): tells a change made here from
   *  one made on another computer or in another window. */
  layoutStep?: LayoutStep;
  /** Bar Replay left with "Save this replay": continued on the next open. */
  replaySession?: SavedReplay;
  /** The panels the tab shows (see app-dialogs `showPanels`). Absent = a new tab's. */
  panels?: TabPanels;
  /** Id of the watchlist the tab shows. Absent = a new tab's: the one shown when it opened. */
  watchlist?: string;
  /** An OakScript editor tab (More menu "Open editor ▸ New tab", #325), not a chart: the chart tab it is linked to
   *  (its studies are the ones the editor's "Add to chart" adds to). Its `panes` are a placeholder, never drawn. */
  editor?: EditorTabLink;
  /** A Script Lab tab (#444): one chart with the editor beside it, the bar inspector and the development footer. */
  lab?: LabState;
  /** A screen tab (the Scalping Desk, the Themes browser), not a chart: its view and that view's state
   *  (window/screens/screen-tab.ts). Its `panes` are a placeholder, never drawn. */
  screen?: ScreenTab;
};

/** The chart tab an editor tab is linked to. */
export type EditorTabLink = { chartTab: string };

/** The bars a Script Lab tab's scripts run on: [from, to], UNIX seconds, both bars included. */
export type TestRange = { from: number; to: number };

/** A Script Lab tab's own state. */
export type LabState = {
  /** Pinned test data: the scripts run on these bars only, and on no new bar. Absent = every loaded bar, live. */
  range?: TestRange;
  /** The pinned data split in and out of sample (#445): the first bar of the out-of-sample part, UNIX seconds, inside
   *  the range. */
  split?: number;
};

export function reviveLab(raw: unknown): LabState | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const { range: r, split } = raw as { range?: { from?: unknown; to?: unknown }; split?: unknown };
  const range = r && typeof r.from === "number" && typeof r.to === "number" && r.from <= r.to ? { from: r.from, to: r.to } : undefined;
  if (!range) return {};
  return typeof split === "number" && split > range.from && split <= range.to ? { range, split } : { range };
}

/** The panels of a tab: the right panel's page (null = closed), the screener (right or bottom panel), the OakScript
 *  editor and the trade journal tab. */
export type TabPanels = { rail: string | null; screener: boolean; editor: boolean; journal: boolean };

/** A new tab's panels: the watchlist in the right panel. */
export const DEFAULT_PANELS: TabPanels = { rail: "base", screener: false, editor: false, journal: false };

/** Stored panels read back (dropped when malformed). */
export function revivePanels(raw: unknown): TabPanels | undefined {
  const p = raw as Partial<TabPanels> | null | undefined;
  if (!p || typeof p !== "object" || !(p.rail === null || typeof p.rail === "string")) return undefined;
  return { rail: p.rail, screener: p.screener === true, editor: p.editor === true, journal: p.journal === true };
}

/** A saved replay read back (dropped when malformed). */
export function reviveReplaySession(raw: unknown): SavedReplay | undefined {
  const r = raw as SavedReplay | null | undefined;
  if (!r || typeof r.time !== "number" || (r.mode !== "ActiveChart" && r.mode !== "AllCharts") || !Array.isArray(r.charts)) return undefined;
  const charts = r.charts.filter(
    (c) => c && typeof c.uid === "string" && typeof c.symbol === "string" && typeof c.interval === "string" && typeof c.session === "string",
  );
  return charts.length ? { time: r.time, mode: r.mode, charts } : undefined;
}

export type LayoutSizes = Partial<Record<LayoutId, Sizing>>;

/** Stored sizes read back: only the templates whose state still fits. */
export function reviveLayoutSizes(raw: unknown): LayoutSizes | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: LayoutSizes = {};
  for (const [id, sizing] of Object.entries(raw as Record<string, unknown>)) {
    const spec = (LAYOUT_SPECS as Record<string, { expr: LayoutExpr }>)[id];
    if (spec && sizingFits(spec.expr, sizing)) out[id as LayoutId] = sizing;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Pane count a layout template requires (one per grid cell). */
export function paneCountFor(layout: LayoutId): number {
  return LAYOUT_SPECS[layout]?.cells.length ?? 1;
}

/** The focused pane of a tab (clamped, never undefined for a chart tab). */
export function activePaneOf(tab: TabChart): PaneChart {
  return tab.panes[tab.activePane] ?? tab.panes[0];
}

/** Grow/shrink a tab's `panes` to match `layout`'s cell count. The charts
 *  beyond the count are kept hidden (`hiddenPanes`) and come back first when
 *  the count grows; the places still empty then clone `template` (the active
 *  pane) so a fresh split shows the same chart. `activePane` is clamped.
 *  Returns the patch to apply. */
export function reconcilePanes(
  tab: Pick<TabChart, "panes" | "hiddenPanes" | "activePane">,
  layout: LayoutId,
): Pick<TabChart, "layout" | "panes" | "hiddenPanes" | "activePane"> {
  const count = paneCountFor(layout);
  const all = tab.hiddenPanes?.length ? [...tab.panes, ...tab.hiddenPanes] : tab.panes;
  const panes = all.slice(0, count);
  const hidden = all.slice(count);
  const template = tab.panes[tab.activePane] ?? tab.panes[0];
  while (panes.length < count) {
    const r = template.visibleLogicalRange;
    const { visibleLogicalRange: _drop, ...rest } = template;
    void _drop;
    panes.push({
      ...rest,
      id: newPaneId(),
      indicators: [...template.indicators],
      savedWhenHidden: false,
      // Same zoom and distance from the last bar, not the template's bar
      // numbers (its loaded history and cell width differ).
      initialScale:
        r && typeof r.barSpacing === "number" && typeof r.rightOffset === "number"
          ? { barSpacing: r.barSpacing, rightOffset: r.rightOffset }
          : template.initialScale,
    });
  }
  return { layout, panes, hiddenPanes: hidden.length ? hidden : undefined, activePane: Math.min(tab.activePane, count - 1) };
}

/** The hidden charts that are saved: the ones the user edited (see
 *  `PaneChart.savedWhenHidden`). */
export function savedHiddenPanes(hidden: PaneChart[] | undefined): PaneChart[] | undefined {
  const kept = hidden?.filter((p) => p.savedWhenHidden !== false);
  return kept?.length ? kept : undefined;
}

/** `next` panes with the "not saved while hidden" mark cleared on every chart
 *  that got or lost a study or a compared symbol, or changed syncing group,
 *  compared with `prev` (same pane id). */
export function markEditedPanes(prev: PaneChart[], next: PaneChart[]): PaneChart[] {
  if (!next.some((p) => p.savedWhenHidden === false)) return next;
  const ids = (list: string[] | undefined) => (list ?? []).slice().sort().join("|");
  return next.map((p) => {
    if (p.savedWhenHidden !== false) return p;
    const was = prev.find((x) => x.id === p.id);
    if (!was || was === p) return p;
    const edited =
      ids(was.indicators) !== ids(p.indicators) ||
      ids(was.compare?.map((c) => c.id)) !== ids(p.compare?.map((c) => c.id)) ||
      was.linkGroup !== p.linkGroup;
    if (!edited) return p;
    const { savedWhenHidden: _s, ...rest } = p;
    return rest;
  });
}

let nextTabId = 1;
export function newTabId(): string {
  return `tab-${nextTabId++}-${Math.random().toString(36).slice(2, 7)}`;
}

let nextPaneId = 1;
export function newPaneId(): string {
  return `pane-${nextPaneId++}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Convenience pane-shaped overrides accepted by `makeTab`. */
type MakeTabPartial = Partial<PaneChart> & { layout?: LayoutId; isChart?: boolean };

/** Studies a brand-new pane starts with (registry ids): the Volume study on
 *  the price pane. Only seeds fresh tabs/panes; persisted panes keep their
 *  own saved list. */
export const DEFAULT_INDICATORS: string[] = ["volume"];

/** Symbol and interval of a brand-new chart. */
export const DEFAULT_SYMBOL = "NASDAQ:AAPL";
export const DEFAULT_INTERVAL = "1D";

export function makeTab(partial: MakeTabPartial = {}): TabChart {
  const { layout = DEFAULT_LAYOUT, isChart = true, ...pane } = partial;
  const base: Omit<PaneChart, "id"> = {
    symbol: pane.symbol ?? DEFAULT_SYMBOL,
    interval: pane.interval ?? DEFAULT_INTERVAL,
    chartType: pane.chartType ?? DEFAULT_CHART_TYPE,
    session: pane.session ?? "RTH",
    indicators: pane.indicators ?? [...DEFAULT_INDICATORS],
  };
  const count = paneCountFor(layout);
  // A new chart starts with the user's chart settings defaults, unless
  // the caller passes its own settings.
  const defaults = pane.settings ? undefined : loadChartSettingsDefaults();
  const seed = (): Partial<PaneChart> =>
    pane.settings
      ? { settings: cloneDraft(pane.settings), settingsFp: SETTINGS_FINGERPRINT, settingsRev: SETTINGS_REV }
      : defaults
        ? { settings: cloneDraft(defaults), settingsFp: SETTINGS_FINGERPRINT, settingsRev: SETTINGS_REV }
        : {};
  const panes = Array.from({ length: count }, () => ({ ...base, ...seed(), id: newPaneId(), indicators: [...base.indicators] }));
  return { id: newTabId(), layout, activePane: 0, panes, numbering: LAYOUT_NUMBERING, isChart, sync: defaultLayoutSync() };
}

/** Studies of a stored chart: ids the indicator library retired come back
 *  as their replacement, with their settings and places in the orders. */
export function reviveStudies(p: Partial<PaneChart>): Pick<PaneChart, "indicators" | "indicatorSettings" | "paneOrder" | "sourceOrder" | "seriesPane" | "paneSizes"> {
  const studies = currentStudies(
    Array.isArray(p.indicators) ? [...p.indicators] : [],
    p.indicatorSettings && typeof p.indicatorSettings === "object" ? p.indicatorSettings : undefined,
  );
  const order = (ids: unknown) =>
    Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string").map((id) => studies.renamed.get(id) ?? id) : undefined;
  const seriesPane = typeof p.seriesPane === "string" && p.seriesPane ? studies.renamed.get(p.seriesPane) ?? p.seriesPane : undefined;
  // A script deleted since: its study has nothing to run, and no legend row to remove it by.
  const kept = withoutDeletedScripts(studies.ids, studies.settings);
  return {
    indicators: kept.ids,
    indicatorSettings: kept.settings,
    paneOrder: order(p.paneOrder),
    sourceOrder: order(p.sourceOrder),
    seriesPane,
    paneSizes: revivePaneSizes(p.paneSizes, studies.renamed),
  };
}

/** One stored chart read back into the current shape. */
function revivePane(p: Partial<PaneChart>): PaneChart {
  const studies = reviveStudies(p);
  return {
    id: typeof p.id === "string" ? p.id : newPaneId(),
    symbol: p.symbol ?? DEFAULT_SYMBOL,
    interval: p.interval ?? DEFAULT_INTERVAL,
    chartType: p.chartType ?? DEFAULT_CHART_TYPE,
    ...(p.styleToRecover && CHART_TYPE_IDS.has(p.styleToRecover) ? { styleToRecover: p.styleToRecover } : {}),
    session: p.session ?? "RTH",
    indicators: studies.indicators,
    indicatorSettings: studies.indicatorSettings,
    compare: reviveCompare(p.compare),
    paneOrder: studies.paneOrder,
    seriesPane: studies.seriesPane,
    paneSizes: studies.paneSizes,
    seriesScale: p.seriesScale === "none" || isScaleKey(p.seriesScale) ? p.seriesScale : undefined,
    sourceOrder: studies.sourceOrder,
    linkGroup: Number.isInteger(p.linkGroup) && (p.linkGroup as number) >= 0 && (p.linkGroup as number) <= 4 ? p.linkGroup : undefined,
    visibleLogicalRange:
      p.visibleLogicalRange &&
      typeof p.visibleLogicalRange.from === "number" &&
      typeof p.visibleLogicalRange.to === "number"
        ? {
            from: p.visibleLogicalRange.from,
            to: p.visibleLogicalRange.to,
            ...(typeof p.visibleLogicalRange.last === "number" ? { last: p.visibleLogicalRange.last } : {}),
            ...(typeof p.visibleLogicalRange.barSpacing === "number" ? { barSpacing: p.visibleLogicalRange.barSpacing } : {}),
            ...(typeof p.visibleLogicalRange.rightOffset === "number" ? { rightOffset: p.visibleLogicalRange.rightOffset } : {}),
            ...(typeof p.visibleLogicalRange.series === "string" ? { series: p.visibleLogicalRange.series } : {}),
          }
        : undefined,
    seriesHidden: p.seriesHidden === true ? true : undefined,
    indicatorsLegendCollapsed: p.indicatorsLegendCollapsed === true ? true : undefined,
    savedWhenHidden: p.savedWhenHidden === false ? false : undefined,
    ...revivePaneSettings(p),
  };
}

/** Normalise a persisted/handed-off tab into the current shape — wraps the old
 *  flat {symbol,interval,…} record into a `panes` array, and ensures the pane
 *  count matches the layout (forward-compatible with already-migrated tabs). */
// deno-lint-ignore no-explicit-any
export function migrateTab(raw: any): TabChart {
  // Charts stored under an earlier numbering keep their place on screen.
  raw = renumberCharts(raw);
  const layout: LayoutId = raw?.layout ?? DEFAULT_LAYOUT;
  const isChart = raw?.isChart ?? true;
  const id = typeof raw?.id === "string" ? raw.id : newTabId();
  let panes: PaneChart[];
  let activePane = Number.isInteger(raw?.activePane) ? raw.activePane : 0;
  if (Array.isArray(raw?.panes) && raw.panes.length > 0) {
    panes = raw.panes.map(revivePane);
  } else {
    const base: PaneChart = {
      id: newPaneId(),
      symbol: raw?.symbol ?? DEFAULT_SYMBOL,
      interval: raw?.interval ?? DEFAULT_INTERVAL,
      chartType: raw?.chartType ?? DEFAULT_CHART_TYPE,
      session: raw?.session ?? "RTH",
      indicators: currentStudies(Array.isArray(raw?.indicators) ? [...raw.indicators] : [], undefined).ids,
    };
    panes = [base];
  }
  // Reconcile to the layout's cell count.
  const sync = reviveLayoutSync(raw?.sync);
  // Hidden charts come back the way a save keeps them: the edited ones only.
  const hiddenPanes = savedHiddenPanes(Array.isArray(raw?.hiddenPanes) ? raw.hiddenPanes.map(revivePane) : undefined);
  const stub: TabChart = { id, layout, activePane, panes, hiddenPanes, numbering: LAYOUT_NUMBERING, isChart, sync };
  // A screen tab's charts are its windows' (screens/screen-charts.ts), not its layout's cells.
  const screenCharts = !raw?.editor?.chartTab && raw?.screen != null;
  const reconciled = screenCharts
    ? { layout, panes, hiddenPanes: undefined, activePane: Math.min(Math.max(0, activePane), panes.length - 1) }
    : reconcilePanes(stub, layout);
  const link: TabLink | undefined =
    raw?.link && typeof raw.link.color === "string" ? { color: raw.link.color as LinkColor } : undefined;
  // Tabs saved before the channels moved to the group carry their own switches:
  // they seed the colour's group once, so the user's choice is kept.
  if (link && raw.link.channels && typeof raw.link.channels === "object" && !linkGroup(link.color)) {
    const pane = reconciled.panes[reconciled.activePane] ?? reconciled.panes[0];
    setLinkGroup(link.color, {
      channels: raw.link.channels as LinkChannels,
      symbol: pane?.symbol,
      interval: pane?.interval,
    });
  }
  const savedLayoutId = typeof raw?.savedLayoutId === "string" ? raw.savedLayoutId : undefined;
  const savedLayoutName = typeof raw?.savedLayoutName === "string" ? raw.savedLayoutName : undefined;
  const pinned = raw?.pinned === true ? true : undefined;
  const layoutSizes = reviveLayoutSizes(raw?.layoutSizes);
  const replaySession = reviveReplaySession(raw?.replaySession);
  const panels = revivePanels(raw?.panels);
  const watchlist = typeof raw?.watchlist === "string" ? raw.watchlist : undefined;
  const editor: EditorTabLink | undefined = typeof raw?.editor?.chartTab === "string" ? { chartTab: raw.editor.chartTab } : undefined;
  const screen = editor ? undefined : reviveScreen(raw?.screen);
  const lab = editor || screen ? undefined : reviveLab(raw?.lab);
  return {
    id,
    isChart: editor || screen ? false : isChart,
    ...reconciled,
    numbering: LAYOUT_NUMBERING,
    sync,
    layoutSizes,
    link,
    pinned,
    savedLayoutId,
    savedLayoutName,
    layoutStep: reviveLayoutStep(raw?.layoutStep),
    replaySession,
    panels,
    watchlist,
    editor,
    lab,
    screen,
  };
}

/** Full "EXCHANGE:TICKER" of a pane symbol (a bare ticker not migrated yet:
 *  the static catalog's listing, else the ticker). */
export function fullSymbolFor(symbol: string): string {
  if (exchangeOf(symbol)) return symbol;
  return SYMBOLS.find((s) => s.ticker === symbol)?.symbolName ?? symbol;
}

/** Tab strip title — "EXCHANGE:TICKER, INTERVAL" of the tab's active pane
 *  (tab caption). */
export function tabTitle(tab: TabChart): string {
  const pane = activePaneOf(tab);
  return `${fullSymbolFor(pane.symbol)}, ${pane.interval}`;
}

/** First letter of a ticker, for the EmptyLogo circle. */
export function tickerInitial(ticker: string): string {
  return (ticker[0] ?? "").toUpperCase();
}

// Per-window storage (Tauri WebView2 windows share one localStorage origin, so
// each window scopes its tab state by its window label — see window-bridge.ts).
const tabsKey = (label: string) => `ot:tabs:${label}`;
const activeKey = (label: string) => `ot:active-tab:${label}`;

type Persisted = { tabs: TabChart[]; activeId: string };

/** Reseed the id counter past a restored id so fresh tabs don't collide. */
function bumpSeqPast(id: string): void {
  const n = Number(/^tab-(\d+)-/.exec(id)?.[1]);
  if (Number.isFinite(n) && n >= nextTabId) nextTabId = n + 1;
}

/**
 * Load this window's tabs. `seed` (a tab handed off by a detach) wins — a
 * detached window opens showing only that one tab. Otherwise restore the
 * label-scoped persisted set, falling back to one new chart (no saved
 * layout) on first run.
 */
export function loadTabs(label: string, seed?: TabChart | null): Persisted {
  if (seed) {
    const tab = migrateTab(seed);
    bumpSeqPast(tab.id);
    return { tabs: [tab], activeId: tab.id };
  }
  try {
    const raw = localStorage.getItem(tabsKey(label));
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const tabs = parsed.map(migrateTab);
        for (const t of tabs) bumpSeqPast(t.id);
        const activeId = localStorage.getItem(activeKey(label));
        return {
          tabs,
          activeId: activeId && tabs.some((t) => t.id === activeId) ? activeId : tabs[0].id,
        };
      }
    }
  } catch {
    /* malformed / unavailable — fall through to defaults */
  }
  const tabs = [makeTab()];
  return { tabs, activeId: tabs[0].id };
}

export function saveTabs(label: string, tabs: TabChart[], activeId: string): void {
  try {
    localStorage.setItem(tabsKey(label), JSON.stringify(tabs));
    localStorage.setItem(activeKey(label), activeId);
  } catch {
    /* best-effort */
  }
}

/** Drop a window's persisted tab state — used to GC closed detached/new windows. */
export function clearTabs(label: string): void {
  try {
    localStorage.removeItem(tabsKey(label));
    localStorage.removeItem(activeKey(label));
  } catch {
    /* best-effort */
  }
}

/** Tabs linked to `color` in every OTHER window (read from their persisted tab
 *  state, which saveTabs keeps current). Windows that closed have already
 *  cleared their keys (window-bridge.ts). */
export function linkedTabCountInOtherWindows(color: LinkColor, exceptLabel: string): number {
  let n = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("ot:tabs:") || key === tabsKey(exceptLabel)) continue;
      const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (!Array.isArray(parsed)) continue;
      for (const t of parsed) if (t?.link?.color === color) n++;
    }
  } catch {
    /* unreadable entry: count what was read */
  }
  return n;
}

/** Charts showing script `scriptId` in every open window (read from their persisted tab state, as above). */
export function chartsShowingScript(scriptId: string): number {
  let n = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith("ot:tabs:")) continue;
      const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
      if (!Array.isArray(parsed)) continue;
      for (const t of parsed as Partial<TabChart>[])
        for (const p of t?.panes ?? []) if (p.indicators?.some((id) => scriptIdOfStudy(id) === scriptId)) n++;
    }
  } catch {
    /* unreadable entry: count what was read */
  }
  return n;
}

/** Number of pinned tabs (they always sit first). */
export function pinnedCount(tabs: TabChart[]): number {
  const i = tabs.findIndex((t) => !t.pinned);
  return i === -1 ? tabs.length : i;
}

/** Where a tab may be inserted: a pinned
 *  tab inside the pinned block, an unpinned one after it. */
export function insertPosition(tabs: TabChart[], pinned: boolean, requested?: number): number {
  const count = pinnedCount(tabs);
  if (pinned) return requested === undefined ? count : Math.min(Math.max(requested, 0), count);
  if (requested !== undefined && requested <= tabs.length) return Math.max(requested, count);
  return tabs.length;
}

/** Drag target index kept on the dragged tab's side of the pinned border. */
export function clampMoveIndex(tabs: TabChart[], from: number, to: number): number {
  const first = tabs.findIndex((t) => !t.pinned);
  if (first === -1) return to;
  if (tabs[from]?.pinned) return to >= first ? first - 1 : to;
  return to < first ? first : to;
}

