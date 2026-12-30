/*
 * Chart-type mapping for lightweight-charts (v5).
 *
 * Ported from the reference mock.
 * Every id in the union renders for real. The types without a built-in series
 * (kagi, pnf, svp, tpo, volFootprint, hlcArea, volCandles, hilo) are
 * lightweight-charts CUSTOM series — transforms + pane renderers live in
 * ./custom-series.ts and ./series-views.ts.
 *
 * Every type reads its Symbol-tab style rows from `tokens.styles`
 * (chart-settings SeriesStyles, factory defaults when uncommitted).
 *
 * Notes on specific types:
 *   • renko / pb / kagi / pnf / range — series-transforms.ts (box-size
 *                    methods, projection bars from the forming bar).
 *   • line family  — Solid = library line; Gradient = GradientLinePaneView.
 *   • column       — ColumnPaneView (columns stand on the pane bottom).
 *   • volCandles   — candle BODY WIDTH follows the volume weight (volume-widths.ts).
 *   • hlcArea      — high/low/close lines + two band fills.
 *   • hilo         — high→low body + value labels.
 *   • volFootprint — footprint-view.ts; its intrabar data comes through
 *                    setDataForType's `extras` (bars without it are plain
 *                    candles).
 *   • svp / tpo    — the series gives the scale its range and draws at most
 *                    the TPO's price line; the profiles are the studies'
 *                    (view/profile-type.ts).
 */
import { BaselineLines } from "./baseline-lines";
import {
  AreaSeries,
  BarSeries,
  BaselineSeries,
  CandlestickSeries,
  LineSeries,
  LineStyle,
  LineType,
  createSeriesMarkers,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type Time,
} from "lightweight-charts";
import type { ChartContext } from "oakscriptjs/script";
import type { ChartTokens } from "./chart-tokens";
import * as kv from "../../data/kv";
import { reportUnorderedBars } from "../../data/error-reports";
import type { CandleStyleS } from "../header/chart-settings";
import { opaqueColor } from "./canvas-util";
import { FootprintPaneView, type FootprintSource } from "./footprint-view";
import {
  HiLoPaneView,
  HlcAreaPaneView,
  KagiPaneView,
  PnfPaneView,
  VolCandlePaneView,
  toHiLo,
  toHlcArea,
  toVolCandles,
} from "./custom-series";
import { ColumnPaneView, GradientLinePaneView, RangedLinePaneView, RangePaneView, type ColumnItem, type RangedItem } from "./series-views";
import {
  boxSize,
  priceOf,
  rangeSize,
  toHeikinAshi,
  toKagi,
  toLineBreak,
  toPnf,
  toRangeBars,
  toRenko,
  type Brick,
  type Candle,
} from "../../data/bars/series-transforms";

// v5 moved markers off the series API into the createSeriesMarkers plugin. One
// plugin per series (cached), reused across setDataForType calls. Used for the
// lineWithMarkers chart type's per-point circles. (Reference: mock chart-types.)
const markersPlugins = new WeakMap<AnySeries, ISeriesMarkersPluginApi<Time>>();
function ensureMarkers(series: AnySeries): ISeriesMarkersPluginApi<Time> {
  let plugin = markersPlugins.get(series);
  if (!plugin) {
    plugin = createSeriesMarkers(series, []);
    markersPlugins.set(series, plugin);
  }
  return plugin;
}

export type ChartTypeId =
  | "bar" | "candle" | "hollowCandle" | "volCandles"
  | "line" | "lineWithMarkers" | "stepline"
  | "area" | "hlcArea" | "baseline"
  | "column" | "hilo"
  | "volFootprint" | "tpo" | "svp"
  | "ha" | "renko" | "pb" | "kagi" | "pnf" | "range";

/** The chart types scripts tell apart (`chart.is_renko`...); every other one is standard. */
export type ScriptChartType = NonNullable<ChartContext["chartType"]>;
const SCRIPT_CHART_TYPES: Partial<Record<ChartTypeId, ScriptChartType>> = {
  ha: "heikinashi", renko: "renko", pb: "linebreak", kagi: "kagi", pnf: "pnf", range: "range",
};
export function scriptChartType(type: ChartTypeId): ScriptChartType {
  return SCRIPT_CHART_TYPES[type] ?? "standard";
}

export const DEFAULT_CHART_TYPE: ChartTypeId = "candle";

/** Types drawn from one value per bar: the only ones of a symbol with a close
 *  and no OHLC (an economic series). */
export const SINGLE_VALUE_TYPES: ReadonlySet<ChartTypeId> = new Set<ChartTypeId>(["area", "baseline", "line", "lineWithMarkers", "stepline", "column"]);

/** Types built from price moves, not drawn on tick intervals (the reference app refuses them there, #376). */
const NOT_ON_TICKS: ReadonlySet<ChartTypeId> = new Set<ChartTypeId>(["renko", "pb", "kagi", "pnf"]);

/** Whether a chart can draw `type`: a close-only symbol (an economic series)
 *  and one-tick bars (`ticks` 1) only single-value types, tick bars none of
 *  the price-move types. */
export function chartTypeAllowed(type: ChartTypeId, closeOnly: boolean, ticks: number | null): boolean {
  if (closeOnly || ticks === 1) return SINGLE_VALUE_TYPES.has(type);
  return ticks === null || !NOT_ON_TICKS.has(type);
}

/** The type a chart on `type` takes instead, or null when it can draw it: the
 *  last single-value type picked on a close-only symbol, a line on one-tick
 *  bars (the reference app), candles on other tick bars. */
export function chartTypeInstead(type: ChartTypeId, closeOnly: boolean, ticks: number | null): ChartTypeId | null {
  if (chartTypeAllowed(type, closeOnly, ticks)) return null;
  if (closeOnly) return lastSingleValueType();
  return ticks === 1 ? "line" : "candle";
}

const LAST_SINGLE_VALUE_KEY = "ot:last-single-value-type";

/** Single-value type last picked on a close-only symbol ("Line with markers" until one is). */
export function lastSingleValueType(): ChartTypeId {
  const v = (kv.getItem(LAST_SINGLE_VALUE_KEY) ?? legacySingleValueType()) as ChartTypeId | null;
  return v && SINGLE_VALUE_TYPES.has(v) ? v : "lineWithMarkers";
}

/** The pick older builds kept in raw localStorage after the store import had run:
 *  copied into the store once so the choice survives the move. */
function legacySingleValueType(): string | null {
  try {
    const v = localStorage.getItem(LAST_SINGLE_VALUE_KEY);
    if (v) kv.setItem(LAST_SINGLE_VALUE_KEY, v);
    return v;
  } catch {
    return null;
  }
}

export function rememberSingleValueType(t: ChartTypeId): void {
  if (!SINGLE_VALUE_TYPES.has(t)) return;
  kv.setItem(LAST_SINGLE_VALUE_KEY, t);
}

export const CHART_TYPE_IDS: ReadonlySet<ChartTypeId> = new Set<ChartTypeId>([
  "bar", "candle", "hollowCandle", "volCandles",
  "line", "lineWithMarkers", "stepline",
  "area", "hlcArea", "baseline",
  "column", "hilo",
  "volFootprint", "tpo", "svp",
  "ha", "renko", "pb", "kagi", "pnf", "range",
]);

/** Icon name (in src/assets/icons) for each chart type. Only the 9 we ship
 *  actually have icons on disk; the rest reference a name Icon will no-op
 *  on, so the header button stays usable but icon-less for unsupported types. */
export const CHART_TYPE_ICON: Record<ChartTypeId, string> = {
  bar: "menu-candles-bars",
  candle: "menu-candles-candles",
  hollowCandle: "menu-candles-hollow-candles",
  volCandles: "menu-candles-volume-candles",
  line: "menu-candles-line",
  lineWithMarkers: "menu-candles-line-with-markers",
  stepline: "menu-candles-step-line",
  area: "menu-candles-area",
  hlcArea: "menu-candles-hlc-area",
  baseline: "menu-candles-baseline",
  column: "menu-candles-columns",
  hilo: "menu-candles-high-low",
  volFootprint: "menu-candles-volume-footprint",
  tpo: "menu-candles-time-price-opportunity",
  svp: "menu-candles-session-volume-profile",
  ha: "menu-candles-heikin-ashi",
  renko: "menu-candles-renko",
  pb: "menu-candles-line-break",
  kagi: "menu-candles-kagi",
  pnf: "menu-candles-point-figure",
  range: "menu-candles-range",
};

export type { OHLC } from "lightweight-charts-drawing/core/coords";
import type { OHLC } from "lightweight-charts-drawing/core/coords";

export type AnySeries = ISeriesApi<
  "Candlestick" | "Bar" | "Line" | "Area" | "Baseline" | "Histogram" | "Custom"
>;

/** TRUE when the top-left legend collapses to a single value instead of the
 *  full O/H/L/C row. The line/area/baseline/column family is built
 *  from one price per bar (the close), so its legend shows just that value;
 *  the bar/candle family (and the algorithmic candle transforms) show all
 *  four. */
export function legendShowsSingleValue(type: ChartTypeId): boolean {
  switch (type) {
    case "line":
    case "lineWithMarkers":
    case "stepline":
    case "area":
    case "hlcArea":
    case "baseline":
    case "column":
    case "tpo":
      return true;
    default:
      return false;
  }
}

/** Library line style of the picker enum (0 solid, 1 dashed, 2 dotted). */
export function libLineStyle(style: number): LineStyle {
  return style === 1 ? LineStyle.Dashed : style === 2 ? LineStyle.Dotted : LineStyle.Solid;
}
const width4 = (w: number) => Math.max(1, Math.min(4, Math.round(w))) as 1 | 2 | 3 | 4;
const TRANSPARENT = "rgba(0,0,0,0)";

/** Candlestick options of a Body / Borders / Wick style (candle rows). */
function candleOptions(c: CandleStyleS) {
  return {
    upColor: c.body ? c.bodyUp : TRANSPARENT,
    downColor: c.body ? c.bodyDown : TRANSPARENT,
    wickVisible: c.wick,
    wickUpColor: c.wickUp,
    wickDownColor: c.wickDown,
    borderVisible: c.border,
    borderUpColor: c.borderUp,
    borderDownColor: c.borderDown,
  };
}

/** Types whose series is rebuilt from the whole history on every live bar
 *  (price-based transforms and the full-width profile / gradient renderers). */
export function isTransformType(type: ChartTypeId): boolean {
  return type === "renko" || type === "pb" || type === "kagi" || type === "pnf" || type === "range";
}

export function createSeriesForType(
  chart: IChartApi,
  type: ChartTypeId,
  tokens: ChartTokens,
  /** Pane of the series (compared symbols in their own pane); default 0. */
  paneIndex?: number,
): AnySeries {
  // The library's addSeries / addCustomSeries take the pane last.
  const pane = paneIndex ?? 0;
  const add: IChartApi["addSeries"] = (def, opts) => chart.addSeries(def, opts, pane);
  const addCustom: IChartApi["addCustomSeries"] = (view, opts) => chart.addCustomSeries(view, opts, pane);
  const st = tokens.styles;
  switch (type) {
    case "bar":
      // Bars: up / down colours, "HLC bars" hides the open tick, thin bars.
      return add(BarSeries, {
        upColor: st.bar.up,
        downColor: st.bar.down,
        openVisible: !st.bar.hlc,
        thinBars: st.bar.thin,
      });
    case "hollowCandle":
      // Per-bar colours in setDataForType (hollow rule).
      return add(CandlestickSeries, candleOptions(st.hollowCandle));
    case "line":
    case "lineWithMarkers":
    case "stepline": {
      const s = st[type];
      if (s.type === "Gradient") {
        return addCustom(
          new GradientLinePaneView({ start: s.start, end: s.end, width: s.width, style: s.style, step: type === "stepline", markers: type === "lineWithMarkers" }),
          { priceLineVisible: true, color: s.end, priceLineStyle: LineStyle.Dotted },
        );
      }
      return add(LineSeries, {
        color: s.color,
        lineWidth: width4(s.width),
        lineStyle: libLineStyle(s.style),
        lineType: type === "stepline" ? LineType.WithSteps : LineType.Simple,
      });
    }
    case "area":
      return add(AreaSeries, {
        lineColor: st.area.line.color,
        lineWidth: width4(st.area.line.width),
        lineStyle: libLineStyle(st.area.line.style),
        topColor: st.area.top,
        bottomColor: st.area.bottom,
      });
    case "hlcArea":
      return addCustom(new HlcAreaPaneView(tokens), {
        priceLineVisible: true,
        color: st.hlcArea.close.color,
      });
    case "hilo":
      return addCustom(new HiLoPaneView(tokens), {
        priceLineVisible: true,
        color: st.hilo.bodyColor,
      });
    case "baseline": {
      const b = st.baseline;
      // baseValue follows the Base level % of the pane (ChartView keeps it
      // in sync with the visible price range).
      // The library strokes both halves with ONE width / style: its line is
      // off and BaselineLines strokes the Top / Bottom lines with their own
      // (the line colours still drive the price label and crosshair marker).
      const series = add(BaselineSeries, {
        lineVisible: false,
        topLineColor: b.top.color,
        bottomLineColor: b.bottom.color,
        lineWidth: width4(b.top.width),
        topFillColor1: b.topFill1,
        topFillColor2: b.topFill2,
        bottomFillColor1: b.bottomFill1,
        bottomFillColor2: b.bottomFill2,
      });
      series.attachPrimitive(new BaselineLines(
        { color: b.top.color, width: width4(b.top.width), style: libLineStyle(b.top.style) },
        { color: b.bottom.color, width: width4(b.bottom.width), style: libLineStyle(b.bottom.style) },
      ));
      return series;
    }
    case "column":
      return addCustom(new ColumnPaneView(), { priceLineVisible: true, color: st.column.up });
    case "kagi":
      return addCustom(new KagiPaneView(tokens), { priceLineVisible: true });
    case "pnf":
      return addCustom(new PnfPaneView(tokens), { priceLineVisible: true });
    case "svp":
      return addCustom(new RangePaneView(), { priceLineVisible: true });
    case "tpo":
      return addCustom(new RangedLinePaneView(st.tpo.line), { priceLineVisible: true, color: st.tpo.line.color });
    case "volFootprint": {
      const view = new FootprintPaneView(tokens);
      const series = addCustom(view, { priceLineVisible: true });
      footprintViews.set(series, view);
      return series;
    }
    case "volCandles":
      return addCustom(new VolCandlePaneView(tokens), {
        priceLineVisible: true,
        color: st.volCandles.bodyUp,
      });
    case "range":
      if (st.range.style === "Bars") {
        return add(BarSeries, {
          upColor: st.range.up,
          downColor: st.range.down,
          openVisible: true,
          thinBars: st.range.thin,
        });
      }
      return add(CandlestickSeries, {
        upColor: st.range.body.up,
        downColor: st.range.body.down,
        borderUpColor: st.range.border.up,
        borderDownColor: st.range.border.down,
        wickUpColor: st.range.wick.up,
        wickDownColor: st.range.wick.down,
        borderVisible: true,
        wickVisible: true,
      });
    case "renko":
    case "pb": {
      // Up / Down bars = fill + border; per-brick colours (incl. projection)
      // in setDataForType. Renko wicks follow the Wick row.
      const s = st[type];
      return add(CandlestickSeries, {
        upColor: s.up.fill,
        downColor: s.down.fill,
        borderUpColor: s.up.border,
        borderDownColor: s.down.border,
        borderVisible: true,
        wickVisible: type === "renko" && st.renko.wick,
        wickUpColor: type === "renko" ? st.renko.wickUp : s.up.border,
        wickDownColor: type === "renko" ? st.renko.wickDown : s.down.border,
      });
    }
    case "ha":
      return add(CandlestickSeries, candleOptions(st.ha));
    default:
      return add(CandlestickSeries, candleOptions(st.candle));
  }
}

/** The footprint view of each footprint series. */
const footprintViews = new WeakMap<object, FootprintPaneView>();

/** A price-based type's items as bars (synthetic time, OHLC, volume) and
 *  the real time of each: the studies run on them and the time axis shows the
 *  real times (reference app). Kept per series by setDataForType. */
export type TransformBars = { bars: OHLC[]; realTime: Map<number, number> };
const transformBarsBySeries = new WeakMap<object, TransformBars>();
export function transformBarsOf(series: AnySeries | null | undefined): TransformBars | null {
  return series ? transformBarsBySeries.get(series) ?? null : null;
}
function keepTransformBars(series: AnySeries, items: { time: Time; open: number; high: number; low: number; close: number; realTime?: number; volume?: number }[]) {
  const realTime = new Map<number, number>();
  const bars = items.map((b) => {
    realTime.set(b.time as number, b.realTime ?? (b.time as number));
    return { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 } as OHLC;
  });
  transformBarsBySeries.set(series, { bars, realTime });
}

/** Where a chart's bars are shown, told with a report of bars out of time order. */
export type BarsContext = { interval: string; replay: boolean; sliced: boolean };

/** Bars in ascending time order, one per time (the last one kept). The chart library checks the order only in its
 *  development build: bars out of order make it throw "Value is null" at paint. Reported once per chart type, with
 *  where the order broke, so their source can be found. */
export function barsInTimeOrder(raw: OHLC[], type: string, context?: BarsContext): OHLC[] {
  for (let i = 1; i < raw.length; i++) {
    if ((raw[i].time as number) > (raw[i - 1].time as number)) continue;
    const byTime = new Map<number, OHLC>();
    for (const b of raw) byTime.set(b.time as number, b);
    const ordered = [...byTime.values()].sort((a, b) => (a.time as number) - (b.time as number));
    reportUnorderedBars(type, { points: raw.length, dropped: raw.length - ordered.length, index: i, time: raw[i].time as number, previous: raw[i - 1].time as number }, context);
    return ordered;
  }
  return raw;
}

/** Time of the newest bar each series was given (its data, then live updates). */
const lastTimeBySeries = new WeakMap<object, number>();
/** Time of the newest bar `series` holds, undefined before its first data. A live update older than it makes the
 *  chart throw "Cannot update oldest data": the bars given were put in order (barsInTimeOrder) while the caller's
 *  list was not. */
export function seriesLastTime(series: AnySeries): number | undefined {
  return lastTimeBySeries.get(series);
}
/** A live update gave `series` a bar at `time`. */
export function noteSeriesUpdate(series: AnySeries, time: number): void {
  const last = lastTimeBySeries.get(series);
  if (last === undefined || time > last) lastTimeBySeries.set(series, time);
}

/** Series data for a chart type. `lastForming`: the newest bar is still
 *  forming (drives projection bars of the price-based types). */
export function setDataForType(
  series: AnySeries,
  type: ChartTypeId,
  bars: OHLC[],
  tokens: ChartTokens,
  extras?: { footprint?: FootprintSource; lastForming?: boolean; context?: BarsContext },
): void {
  const raw = barsInTimeOrder(bars, type, extras?.context);
  if (raw.length > 0) lastTimeBySeries.set(series, raw[raw.length - 1].time as number);
  else lastTimeBySeries.delete(series);
  const st = tokens.styles;
  const forming = !!extras?.lastForming;
  const custom = series as ISeriesApi<"Custom">;
  switch (type) {
    case "kagi": {
      const box = boxSize(raw, st.kagi.box);
      const items = toKagi(raw, box, forming);
      keepTransformBars(series, items.map((k) => ({ ...k, open: k.start, close: k.end, high: Math.max(k.start, k.end), low: Math.min(k.start, k.end) })));
      custom.setData(items);
      return;
    }
    case "pnf": {
      const box = boxSize(raw, st.pnf.box);
      const items = toPnf(raw, box, st.pnf.reversal, st.pnf.source, st.pnf.oneStepBack, forming);
      // A column as a bar: its boxes' span, X rising, O falling.
      keepTransformBars(series, items.map((c) => {
        const lo = c.min - c.box;
        return { ...c, open: c.kind === "x" ? lo : c.max, close: c.kind === "x" ? c.max : lo, high: c.max, low: lo };
      }));
      custom.setData(items);
      return;
    }
    case "svp": {
      // Price label and line in the colour of the volume of the bar's side.
      const up = opaqueColor(st.svp.upVolume);
      const down = opaqueColor(st.svp.downVolume);
      custom.setData(raw.map((r): RangedItem => ({ time: r.time, value: r.close, high: r.high, low: r.low, color: r.close >= r.open ? up : down })));
      return;
    }
    case "tpo":
      custom.setData(raw.map((r): RangedItem => ({ time: r.time, value: priceOf(r, st.tpo.source), high: r.high, low: r.low })));
      return;
    case "volFootprint": {
      const view = footprintViews.get(series);
      if (view) custom.setData(view.build(raw, extras?.footprint, tokens));
      return;
    }
    case "hlcArea":
      custom.setData(toHlcArea(raw));
      return;
    case "volCandles": {
      const items = toVolCandles(raw);
      custom.setData(items);
      const last = items[items.length - 1];
      if (last) {
        const c = st.volCandles;
        const up = c.prevClose && last.prevClose != null ? last.close >= last.prevClose : last.close >= last.open;
        custom.applyOptions({ color: up ? c.bodyUp : c.bodyDown });
      }
      return;
    }
    case "hilo":
      custom.setData(toHiLo(raw));
      return;
    case "column": {
      const c = st.column;
      const items: ColumnItem[] = raw.map((r, i) => {
        const v = priceOf(r, c.source);
        const ref = c.prevClose ? (i > 0 ? priceOf(raw[i - 1], c.source) : r.open) : r.open;
        return { time: r.time, value: v, fill: (c.prevClose ? v >= ref : r.close >= r.open) ? c.up : c.down };
      });
      custom.setData(items);
      const last = items[items.length - 1];
      if (last) custom.applyOptions({ color: last.fill });
      return;
    }
    case "line":
    case "lineWithMarkers":
    case "stepline": {
      const s = st[type];
      const d = raw.map((r) => ({ time: r.time, value: priceOf(r, s.source) }));
      if (s.type === "Gradient") {
        custom.setData(d);
        return;
      }
      (series as ISeriesApi<"Line">).setData(d);
      if (type === "lineWithMarkers") {
        // Markers: filled circles in the line colour, radius width + 2,
        // only while they fit the bar spacing (library markers size to the
        // bar spacing).
        ensureMarkers(series).setMarkers(
          raw.map((r) => ({ time: r.time, position: "inBar" as const, color: s.color, shape: "circle" as const, size: 0.6 })),
        );
      } else {
        markersPlugins.get(series)?.setMarkers([]);
      }
      return;
    }
    case "area":
    case "baseline": {
      const src = type === "area" ? st.area.source : st.baseline.source;
      (series as ISeriesApi<"Area">).setData(raw.map((r) => ({ time: r.time, value: priceOf(r, src) })));
      return;
    }
    case "bar": {
      const b = st.bar;
      (series as ISeriesApi<"Bar">).setData(
        raw.map((r, i) => {
          const ref = b.prevClose ? (i > 0 ? raw[i - 1].close : r.open) : r.open;
          const bar = { time: r.time, open: r.open, high: r.high, low: r.low, close: r.close };
          return b.prevClose ? { ...bar, color: r.close >= ref ? b.up : b.down } : bar;
        }),
      );
      return;
    }
    case "hollowCandle": {
      // Hollow candles: colour = close vs the PREVIOUS close, fill = close
      // vs the bar's own open (close > open → hollow).
      const c = st.hollowCandle;
      const data: CandlestickData[] = raw.map((r, i) => {
        const up = r.close >= (i > 0 ? raw[i - 1].close : r.open);
        const hollow = r.close > r.open;
        return {
          time: r.time, open: r.open, high: r.high, low: r.low, close: r.close,
          color: hollow || !c.body ? TRANSPARENT : up ? c.bodyUp : c.bodyDown,
          borderColor: up ? c.borderUp : c.borderDown,
          wickColor: up ? c.wickUp : c.wickDown,
        };
      });
      (series as ISeriesApi<"Candlestick">).setData(data);
      return;
    }
    case "renko":
    case "pb":
    case "range": {
      let bricks: Brick[];
      if (type === "renko") bricks = toRenko(raw, boxSize(raw, st.renko.box), st.renko.source, forming);
      else if (type === "pb") bricks = toLineBreak(raw, st.pb.lines, forming);
      else bricks = toRangeBars(raw, rangeSize(raw), st.range.phantom, forming);
      keepTransformBars(series, bricks);
      const data = bricks.map((b) => {
        const base = { time: b.time, open: b.open, high: b.high, low: b.low, close: b.close };
        if (type === "range") {
          const r = st.range;
          if (r.style === "Bars") return { ...base, color: b.proj ? (b.up ? r.projUp : r.projDown) : (b.up ? r.up : r.down) };
          if (!b.proj) return base;
          const c = b.up ? r.projCandles.up : r.projCandles.down;
          return { ...base, color: c, borderColor: c, wickColor: c };
        }
        const s = st[type];
        const fb = b.proj ? (b.up ? s.projUp : s.projDown) : (b.up ? s.up : s.down);
        return { ...base, color: fb.fill, borderColor: fb.border, ...(type === "renko" ? { wickColor: b.up ? st.renko.wickUp : st.renko.wickDown } : {}) };
      });
      (series as ISeriesApi<"Candlestick">).setData(data);
      return;
    }
    case "ha": {
      const c = st.ha;
      const ha = toHeikinAshi(raw);
      (series as ISeriesApi<"Candlestick">).setData(c.prevClose ? prevCloseColored(ha, c) : ha);
      return;
    }
    default: {
      // candle
      const c = st.candle;
      const bars = raw.map((r) => ({ time: r.time, open: r.open, high: r.high, low: r.low, close: r.close }));
      (series as ISeriesApi<"Candlestick">).setData(c.prevClose ? prevCloseColored(bars, c) : bars);
    }
  }
}

/** "Color bars based on previous close": each bar's colours compare its close
 *  to the PREVIOUS bar's close (first bar: its own open). */
function prevCloseColored(bars: Candle[], c: CandleStyleS): CandlestickData[] {
  return bars.map((b, i) => {
    const up = b.close >= (i > 0 ? bars[i - 1].close : b.open);
    return {
      ...b,
      color: c.body ? (up ? c.bodyUp : c.bodyDown) : TRANSPARENT,
      borderColor: up ? c.borderUp : c.borderDown,
      wickColor: up ? c.wickUp : c.wickDown,
    };
  });
}

/** Last Heikin-Ashi bar (the value the HA series' own label shows). */
export function heikinAshiLast(raw: OHLC[]): Candle | null {
  const ha = toHeikinAshi(raw);
  return ha.length ? ha[ha.length - 1] : null;
}
