/*
 * StudyDrawing — draws the result of ONE study on a chart, scoped to a single pane. The library's renderer draws the
 * result (plots, fills, hlines, markers, arrows, bar / background colours, candles, labels, lines, boxes, tables);
 * this adds what belongs to the app: the Style tab overrides (palette colours, plot type, price line, diamonds of a
 * step line), the study options (labels on the price scale, precision), Volume's own hidden scale, "Scale price
 * chart only", the selection markers, the profiles and the pane holder of a study that draws nothing.
 *
 * It never asks for a calculation: IndicatorLayer hands it a result (`draw`), the chart objects are updated.
 */
import {
  LineSeries,
  type IChartApi,
  type ISeriesApi,
  type ISeriesPrimitive,
  type SeriesType,
  type Time,
} from 'lightweight-charts';
import type { Bar, PlotConfig, IndicatorResult } from 'oakscriptjs';
import type { StudyChart } from './script-chart';
import type { IndicatorRegistryEntry } from 'lightweight-charts-indicators';
import { IndicatorRenderer, type PlotOverride } from 'lightweight-charts-indicators/render';
import { reportUnorderedData } from '../../../data/error-reports';
import type { OwnScaleMeta, PlotDefaultVisible, PlotPalette } from './volume';
import { SelectionMarkers, type BackgroundAt } from '../selection-markers';
import { labelWanted, setSeriesScale } from '../scales/extra-axes';
import { StepDiamondsPrimitive } from './step-diamonds';
import { VolumeColumnsPrimitive, type ColumnPoint } from './volume-columns';
import { FundamentalLabelsPrimitive, type FundamentalLabel } from './fundamental-labels';
import { isStrategyId } from './strategy-entries';
import { VbpPrimitive } from '../profiles/vbp-primitive';
import type { VbpDraw } from '../profiles/vbp-studies';
import { TpoPrimitive, type TpoBlockHit } from '../profiles/tpo-primitive';
import type { TpoDraw } from '../profiles/tpo-engine';
import { uiTheme } from '../../header/chart-settings';
import { studyScaleFormat } from '../price-format';
import { cachedSymbolSessions } from '../../../data/session';
import { sessionFutureSlots } from './future-slots';
import { applyStyleOverrides, type StyleEntry } from './style-outputs';
import { isLibraryEntry } from './registry';
import { translatedPlotConfig, translatedStudyResult } from '../../../i18n/study-text';
import { isUserIndicatorId } from './user-scripts';
import { windowResult, type DrawWindow } from './draw-window';
import { studyErrorOf, type StudyError } from './study-error';

export type PlotPoint = { time: number; value: number; color?: string };
type PlotStyle = NonNullable<PlotConfig['style']>;

/** Whether a plot is drawn: the Style tab check box, else the plot's default
 *  (`defaultVisible: false` = hidden until checked, e.g. Volume MA; a plot with `display: 'none'` is listed unchecked,
 *  as the reference lists a plot hidden by default). */
export function plotShown(plotDef: { defaultVisible?: boolean; display?: string }, ov: PlotStyleOverride | undefined): boolean {
  return ov?.visible ?? plotDef.defaultVisible ?? plotDef.display !== 'none';
}

/** A plot with a plain colour list (PlotConfig.palette): the drawn colours the Style tab changed, original -> new
 *  (the renderer replaces the per-point colours). */
export function plotPaletteOverride(def: PlotConfig & PlotPalette, ov: PlotStyleOverride | undefined): Record<string, string> | undefined {
  const pal = def.palette;
  if (!pal?.length || typeof pal[0] !== 'string' || !ov?.palette) return undefined;
  const map: Record<string, string> = {};
  (pal as string[]).forEach((c, i) => {
    const next = ov.palette![i];
    if (next && next !== c) map[c] = next;
  });
  return Object.keys(map).length ? map : undefined;
}

/**
 * Options applied only when they differ from the target's: applying the same series or scale options again on every
 * draw (a live tick) made the chart lay its panes out again and paint a second time (#259).
 */
function applyChanged(target: { options(): unknown; applyOptions(o: never): void }, patch: Record<string, unknown>): void {
  if (!holds(target.options(), patch)) target.applyOptions(patch as never);
}

/** `current` has the values of `wanted` (the keys of `wanted` only, objects compared key by key). */
function holds(current: unknown, wanted: unknown): boolean {
  if (wanted !== null && typeof wanted === 'object' && !Array.isArray(wanted)) {
    if (current === null || typeof current !== 'object') return false;
    for (const k in wanted as Record<string, unknown>) if (!holds((current as Record<string, unknown>)[k], (wanted as Record<string, unknown>)[k])) return false;
    return true;
  }
  // Functions by identity: the main series' formatter is the same one, an autoscale provider is new on every draw.
  return Object.is(current, wanted);
}

/**
 * Plot points with an na point at each skipped bar: OakScript plot() output leaves the na bars out, and a
 * line-break plot must break there.
 */
function withGaps(data: PlotPoint[], bars: Bar[]): PlotPoint[] {
  const index = new Map(bars.map((b, i) => [b.time as unknown as number, i]));
  const out: PlotPoint[] = [];
  let prev = -1;
  for (const p of data) {
    const i = index.get(p.time);
    if (i !== undefined && prev >= 0 && i > prev + 1) out.push({ time: bars[prev + 1].time as unknown as number, value: NaN });
    out.push(p);
    if (i !== undefined) prev = i;
  }
  return out;
}

/** Plot type of the Style tab (its ids) as a script plot style. */
function plotStyleOf(plotType: string | undefined): PlotStyle | undefined {
  if (plotType === undefined) return undefined;
  return (plotType === 'steplinediamond' ? 'stepline_diamond' : plotType) as PlotStyle;
}

/** Plot styles the renderer draws with a primitive on an anchor series, not with a plot series. */
const ANCHOR_STYLES = new Set<string>(['cross', 'linebr', 'steplinebr']);

/** Dash pattern of a plot's line (the script's `linestyle`). */
export type PlotLineStyle = "solid" | "dashed" | "dotted";

/** The plots with the line styles of the Style tab. The renderer takes a line style from the plot's declaration only,
 *  not from its overrides. */
export function applyLineStyles(plots: PlotConfig[], styles: IndicatorStyleOverrides): PlotConfig[] {
  return plots.map((plot) => {
    const lineStyle = styles[plot.id]?.lineStyle;
    return lineStyle === undefined || lineStyle === plot.linestyle ? plot : { ...plot, linestyle: lineStyle };
  });
}

/** A user override for one plot (Settings → Style). Any field left undefined
 *  falls back to the registry's plotConfig default. */
export type PlotStyleOverride = {
  color?: string;
  lineWidth?: number;
  /** Line plots and hlines: solid, dashed or dotted. */
  lineStyle?: PlotLineStyle;
  visible?: boolean;
  /** Settings -> Style plot-type button (plot types: line, linebr,
   *  stepline, steplinebr, steplinediamond, histogram, cross, area, areabr,
   *  columns, circles). */
  plotType?: string;
  /** Plot-type menu "Price line": a horizontal line at the plot's last value. */
  priceLine?: boolean;
  /** Palette plots (PlotPalette): the colour of each palette entry. Other outputs with a palette (shapes, background /
   *  bar colours, fills, candle bodies): the colour of each palette entry. */
  palette?: string[];
  // Other outputs than line plots (style-outputs.ts), stored under `<kind>:<id>`:
  /** Shape: its shape (PineScript shape name: triangleup, labeldown, ...). */
  shape?: string;
  /** Shape / character: its location (abovebar, belowbar, top, bottom, absolute). */
  location?: string;
  /** Character: the character. */
  char?: string;
  /** Arrows: up / down colours. */
  colorUp?: string;
  colorDown?: string;
  /** Candles: wick / border colours, or the colours of their palettes. */
  wickColor?: string;
  borderColor?: string;
  wickPalette?: string[];
  borderPalette?: string[];
  /** Hline: value. */
  price?: number;
  /** Gradient fill: top / bottom colours. */
  topColor?: string;
  bottomColor?: string;
};
/** Per-plot style overrides for a study, keyed by plot id (other outputs: `<kind>:<id>`, see style-outputs.ts). */
export type IndicatorStyleOverrides = Record<string, PlotStyleOverride>;

/** What a draw shows: the study, its last result (null: none), whether the study is drawn at all, and the bars and
 *  settings the result is for. `plotDefs`: the study's plots as this chart draws them, read only when plots are drawn. */
export type StudyFrame = {
  entry: IndicatorRegistryEntry | null;
  result: any;
  shown: boolean;
  bars: Bar[];
  inputs: Record<string, unknown>;
  styles: IndicatorStyleOverrides;
  plotDefs: () => IndicatorRegistryEntry['plotConfig'];
};

/** Before the first draw. */
const NO_FRAME: StudyFrame = { entry: null, result: null, shown: false, bars: [], inputs: {}, styles: {}, plotDefs: () => [] };

/** The chart objects of one study instance: its series, its primitives and its place among the scales. */
export class StudyDrawing {
  private chart: IChartApi;
  private paneIndex: number;
  private detachedScale: string | null = null;
  /** The detached scale is a side scale with its axis (a study pinned to
   *  the other side's scale), not a hidden one. */
  private detachedAxis = false;
  /** Pinned to a scale ("Pin to scale"): a study with a scale of its own in
   *  its metadata (Volume) takes the pinned one instead. */
  private scalePinned = false;
  /** Draws the study's result; re-created when the chart's main series changes. */
  private renderer: IndicatorRenderer | null = null;
  private rendererMain: ISeriesApi<SeriesType> | null = null;
  private mainSeries: () => ISeriesApi<SeriesType> | null = () => null;
  /** Series this layer adds itself (the pane holder of a hidden study). */
  private extraSeries: ISeriesApi<SeriesType>[] = [];
  private detachers: Array<() => void> = [];
  /** Plot series of each drawn plot with the plot's points (selection
   *  markers sit on the plot values). */
  private plotSeries: { series: ISeriesApi<SeriesType>; data: PlotPoint[] }[] = [];
  /** Selection markers while the study is selected (null = not selected). */
  private selectionBg: BackgroundAt | null = null;
  private markerDetachers: Array<() => void> = [];
  /** "Scale price chart only": id of the main series' price scale whose
   *  auto-scale leaves this study out (null = included). */
  private seriesOnlyScale: string | null = null;
  // Scales → "Indicators and financials": last-value axis labels on the PLOT
  // series (hlines / fills / anchors stay unlabeled — they aren't study
  // values). Applied at series creation; render() re-creates the series, so a
  // change takes effect on the next render.
  private lastValueVisible = true;
  private nameLabelsVisible = false;
  // Per-study Style options (indicator-options.ts): "Labels on price scale"
  // (ANDed with the global flag above) and "Precision" (null = Default).
  private labelsOnScale = true;
  private precision: number | null = null;
  /** The chart the study is on: its symbol and interval give the slots after the last bar. */
  private scriptChart: StudyChart | undefined;
  /** What the draw under way (or the last one) shows. */
  private frame: StudyFrame = NO_FRAME;

  constructor(chart: IChartApi, paneIndex: number) {
    this.chart = chart;
    this.paneIndex = paneIndex;
  }

  setLastValueVisible(v: boolean): void {
    this.lastValueVisible = v;
  }

  /** Plot-name labels next to the price labels (the global "Name" option AND
   *  the study's "Labels on price scale"). */
  setNameLabelsVisible(v: boolean): void {
    this.nameLabelsVisible = v;
  }

  setScriptChart(chart: StudyChart | undefined): void {
    this.scriptChart = chart;
  }

  /** Bars the study draws (null: all), set by the controller as the view moves. */
  private drawWindow: DrawWindow | null = null;
  /** Draw in another window (at the next draw); false when it is the window already. */
  setDrawWindow(win: DrawWindow | null): boolean {
    if (win === this.drawWindow) return false;
    this.drawWindow = win;
    return true;
  }

  /** The chart shows Volume Candles: column plots take the widths of the candles (applied at the next draw). */
  private volumeCandles = false;
  setVolumeCandles(on: boolean): void {
    this.volumeCandles = on;
  }

  /** The chart's main price series (markers next to the bars, bar colours). */
  setMainSeries(get: () => ISeriesApi<SeriesType> | null): void {
    this.mainSeries = get;
  }

  /** Per-study options, applied to the plot series at the next render. */
  setPlotOptions(o: { labelsOnScale: boolean; precision: number | null }): void {
    this.labelsOnScale = o.labelsOnScale;
    this.precision = o.precision;
  }

  /** Last-value label on a plot series: global setting AND the study's. */
  private get plotLabel(): boolean {
    return this.lastValueVisible && this.labelsOnScale;
  }

  /** Scale of its own (hidden, over the whole pane) for a study that shares
   *  a pane whose scale shows other values; null = the pane's scale. `axis`:
   *  a side scale with its axis ("left" / "right"). `pinned`: the study is
   *  pinned to a scale (its metadata's own scale is not used). */
  setDetachedScale(id: string | null, axis = false, pinned = false): void {
    this.detachedScale = id;
    this.detachedAxis = axis && !!id;
    this.scalePinned = pinned;
  }

  /** The pane moved (Settings pane controls: move up / down). */
  setPaneIndex(i: number): void {
    this.paneIndex = i;
    this.renderer?.setPaneIndex(i);
  }

  /** Drawn in the price pane (over the main series, on its scale) or in a
   *  study pane; `scaleIds` reads the main series' scale and the side of the
   *  study panes' own scales. */
  private pricePane = false;
  private scaleIds: () => { price: string; pane: string } = () => ({ price: 'right', pane: 'right' });
  setPricePane(on: boolean, scaleIds: () => { price: string; pane: string }): void {
    this.pricePane = on;
    this.scaleIds = scaleIds;
  }

  /** The renderer's price pane is pane 0: an indicator over the series is
   *  drawn as an overlay there only (elsewhere it is drawn in its pane). */
  private get rendererOverlay(): boolean {
    return this.pricePane && this.paneIndex === 0;
  }

  /** "Scale price chart only" leaves the study out of the series' scale
   *  autoscale (a study over the series on that scale; Volume's own hidden
   *  scale and a detached scale keep theirs). */
  private leftOutOfAutoscale(ownScale: boolean): boolean {
    return this.pricePane && this.seriesOnlyScale !== null && !ownScale && !this.detachedScale;
  }

  /** The library deletes a pane left empty while other panes exist: clearing
   *  the study before its redraw would delete its pane and the redraw would
   *  open a new one at the default height, losing the user's pane size. Keep
   *  the pane alive across the redraw. */
  inPreservedPane(fn: () => void): void {
    const pane = this.chart.panes()[this.paneIndex];
    const preserved = pane?.preserveEmptyPane() ?? false;
    pane?.setPreserveEmptyPane(true);
    try {
      fn();
    } finally {
      pane?.setPreserveEmptyPane(preserved);
    }
  }

  /** Draw a study's last result (nothing when it is not drawn or has no result).
   *  `reuseSeries`: keep the series of the previous draw (live update). Gives the error of a result the chart
   *  refused (nothing of it stays drawn), else null. */
  draw(frame: StudyFrame, reuseSeries = false): StudyError | null {
    this.frame = frame;
    this.liveDraw = reuseSeries;
    this.detachMarkers();
    this.removeExtras();
    this.plotSeries = [];
    const entry = frame.entry;
    const full = frame.result;
    const renderer = this.rendererFor();
    if (!entry || !full || !frame.shown) {
      renderer.clear();
      // A study in its own pane that draws nothing (eye off, or off its
      // Visibility intervals) keeps its pane and status line. The library
      // drops a pane once its last series goes, so hold it with an
      // empty, invisible series.
      if (!this.pricePane && entry && frame.bars.length) {
        this.extraSeries.push(this.chart.addSeries(LineSeries, { visible: false, lastValueVisible: false, priceLineVisible: false }, this.paneIndex));
      }
      return null;
    }

    // On a long history only the bars around the view are drawn (draw-window.ts).
    const { bars, result } = this.drawWindow ? windowResult(frame.bars, full, this.drawWindow) : { bars: frame.bars, result: full };
    const styles = frame.styles;
    const ownScale = !!(entry.metadata as OwnScaleMeta | undefined)?.ownScaleId && !this.scalePinned;
    const overrides: Record<string, PlotOverride> = {};
    let plots: Record<string, PlotPoint[]> = result.plots ?? {};
    const columns = new Map<string, { points: ColumnPoint[]; base: number }>();
    for (const def of frame.plotDefs()) {
      const ov = styles[def.id];
      const style = plotStyleOf(ov?.plotType);
      const palette = plotPaletteOverride(def as PlotConfig & PlotPalette, ov);
      const shown = plotShown(def as PlotDefaultVisible, ov);
      overrides[def.id] = {
        ...(shown ? {} : { visible: false }),
        ...(ov?.color !== undefined && { color: ov.color }),
        ...(ov?.lineWidth !== undefined && { lineWidth: ov.lineWidth }),
        ...(style && { style }),
        ...(palette && { palette }),
      };
      // A plot turned off is not drawn (the renderer skips it): nothing to prepare.
      if (!shown) continue;
      const effective = style ?? def.style ?? 'line';
      if ((effective === 'linebr' || effective === 'steplinebr') && plots[def.id]?.length) {
        if (plots === result.plots) plots = { ...plots };
        plots[def.id] = withGaps(plots[def.id], bars);
      }
      // Volume Candles: the columns are drawn as wide as their candle (volume-columns.ts); the plot series draws
      // them transparent.
      if (this.volumeCandles && effective === 'columns' && plots[def.id]?.length) {
        const plain = ov?.color ?? def.color ?? '#2962FF';
        const points: ColumnPoint[] = [];
        for (const p of plots[def.id]) {
          if (p.value == null || Number.isNaN(p.value)) continue;
          const own = (p as { color?: string }).color;
          points.push({ time: p.time as unknown as number, value: p.value, color: (own && palette?.[own]) ?? own ?? plain });
        }
        columns.set(def.id, { points, base: (def as { histbase?: number }).histbase ?? 0 });
        if (plots === result.plots) plots = { ...plots };
        plots[def.id] = plots[def.id].map((p) => ({ ...p, color: 'transparent' }));
      }
    }

    // The other outputs with their Style overrides (shapes, arrows, colours, candles, hlines, fills, drawings).
    const styled = applyStyleOverrides(entry as unknown as StyleEntry, result, styles, bars);
    // A built-in study's text in the interface language; a user's script or strategy keeps its own.
    const library = isLibraryEntry(entry) || (!isUserIndicatorId(entry.id) && !isStrategyId(entry.id));
    renderer.setPaneIndex(this.paneIndex);
    renderer.setFutureSlots(this.futureSlots());
    try {
      this.renderResult(renderer, entry, styled, plots, library, bars, overrides, ownScale, reuseSeries);
    } catch (err) {
      // A result the chart library refuses (times out of order…) must not stop the chart's own update (a symbol
      // change left half applied, #307): the study shows the error instead.
      renderer.clear();
      // eslint-disable-next-line no-console
      console.warn(`[indicators] ${entry.id} failed to draw`, err);
      return studyErrorOf(err);
    }
    this.afterRender(entry, result, plots, overrides, ownScale, columns);
    return null;
  }

  private renderResult(
    renderer: IndicatorRenderer,
    entry: IndicatorRegistryEntry,
    styled: ReturnType<typeof applyStyleOverrides>,
    plots: Record<string, PlotPoint[]>,
    library: boolean,
    bars: Bar[],
    overrides: Record<string, PlotOverride>,
    ownScale: boolean,
    reuseSeries: boolean,
  ): void {
    const plotConfig = applyLineStyles(this.frame.plotDefs(), this.frame.styles);
    renderer.render(
      {
        overlay: this.rendererOverlay,
        plotConfig: library ? translatedPlotConfig(plotConfig) : plotConfig,
        hlineConfig: styled.hlineConfig as IndicatorRegistryEntry["hlineConfig"],
        fillConfig: styled.fillConfig as IndicatorRegistryEntry["fillConfig"],
        arrowConfig: (entry as { arrowConfig?: never }).arrowConfig,
      },
      (library ? translatedStudyResult({ ...styled.result, plots } as IndicatorResult) : { ...styled.result, plots }) as IndicatorResult,
      bars,
      {
        inputs: this.frame.inputs,
        plots: overrides,
        lastValueVisible: this.plotLabel,
        titleVisible: this.nameLabelsVisible && this.labelsOnScale,
        precision: this.precision,
        // Volume's own hidden scale keeps its auto-scale.
        autoscale: !this.leftOutOfAutoscale(ownScale),
        reuseSeries,
      },
    );
  }

  /** Slots after the last bar of the times a drawing gives (xloc.bar_time) on the symbol's trading calendar, as the
   *  reference app's time scale continues after the last bar; null (calendar time) until the sessions are known. */
  private futureSlots() {
    const chart = this.scriptChart;
    const sessions = chart?.tickerid ? cachedSymbolSessions(chart.tickerid) : null;
    if (!sessions || !chart?.timeframe) return null;
    return sessionFutureSlots(chart.timeframe, chart.sessionType === 'extended' ? sessions.extended : sessions.regular, sessions.barGrid);
  }

  /** The draw under way is a live update (reuseSeries). */
  private liveDraw = false;

  /** The renderer of the current main series (a new one when it changed). */
  private rendererFor(): IndicatorRenderer {
    const main = this.mainSeries();
    if (!this.renderer || main !== this.rendererMain) {
      try { this.renderer?.clear(); } catch { /* the old main series is gone */ }
      this.renderer = new IndicatorRenderer(this.chart, {
        paneIndex: this.paneIndex,
        mainSeries: main ?? undefined,
        // Points out of time order are drawn in order; which study gave them tells where they come from (#360).
        // A user's script is not named.
        onUnorderedData: (info) => {
          const id = this.frame.entry?.id ?? '';
          reportUnorderedData(isUserIndicatorId(id) || isStrategyId(id) ? 'script' : id, info, this.liveDraw);
        },
      });
      this.rendererMain = main;
    }
    return this.renderer;
  }

  /** The series the renderer drew each plot with, then the app's additions
   *  to them. series() lists the plot series first (plotConfig order), then
   *  the other series, which start with the anchor series of the plots drawn
   *  by a primitive (cross, line with breaks), also in plotConfig order. */
  private afterRender(
    entry: IndicatorRegistryEntry,
    result: any,
    plots: Record<string, PlotPoint[]>,
    overrides: Record<string, PlotOverride>,
    ownScale: boolean,
    columns: Map<string, { points: ColumnPoint[]; base: number }>,
  ): void {
    const series = this.renderer!.series();
    const drawn = this.frame.plotDefs()
      .filter((def) => plots[def.id]?.length && this.drawnByRenderer(def, overrides[def.id], result))
      .map((def) => ({ def, style: overrides[def.id].style ?? def.style ?? 'line' }));
    const plotCount = drawn.filter((d) => !ANCHOR_STYLES.has(d.style)).length;
    // A study on the symbol's price scale with the default precision writes
    // its values like the symbol (thousands separators, tick decimals): the
    // scale takes its number format from one of its series, so a second
    // format on it would change the labels and the scale width.
    const mainFormat = this.pricePane && !ownScale && !this.detachedScale && this.precision === null ? this.mainSeries()?.options().priceFormat : undefined;
    if (mainFormat) for (const s of series) applyChanged(s, { priceFormat: mainFormat });
    // Elsewhere, with the default precision: the study's own value format (reference), for its scale labels.
    const own = (entry as { format?: { type: "price" | "volume" | "percent"; precision?: number } }).format;
    if (!mainFormat && this.precision === null && own) {
      const precision = own.type === "volume" ? 2 : (own.precision ?? 2);
      const priceFormat =
        studyScaleFormat(own.type, precision) ??
        (own.type === "volume" ? { type: "volume" as const, precision } : { type: own.type, precision, minMove: 1 / 10 ** precision });
      for (const s of series) applyChanged(s, { priceFormat });
    }
    // A language writing numbers with other marks: the library's own formats ("1234.50") in the language's marks,
    // with their decimals.
    for (const s of series) {
      const pf = (s as ISeriesApi<SeriesType>).options().priceFormat;
      const local = pf.type === "custom" ? null : studyScaleFormat(pf.type, pf.precision ?? 2);
      if (local) applyChanged(s, { priceFormat: local });
    }
    if (this.detachedScale && !ownScale && this.detachedAxis) {
      // A scale with its axis (a side scale, or an extra axis that draws the
      // plots' last-value labels itself).
      for (const s of series) setSeriesScale(s as ISeriesApi<SeriesType>, this.detachedScale, (s as ISeriesApi<SeriesType>).options().lastValueVisible || labelWanted(s));
    } else if (this.detachedScale && !ownScale) {
      // No axis for this scale: no value label either.
      for (const s of series) applyChanged(s, { priceScaleId: this.detachedScale, lastValueVisible: false });
      const scale = (series[0] as ISeriesApi<SeriesType> | undefined)?.priceScale();
      if (scale) applyChanged(scale, { visible: false, scaleMargins: this.noScaleMargins(entry) });
    } else if (!ownScale) {
      // Over the series: on the series' scale (in a pane it shares with
      // another study the series has the other side); a study pane: on the
      // study panes' side.
      const ids = this.scaleIds();
      const id = this.pricePane ? ids.price : ids.pane;
      for (const s of series) {
        if ((s as ISeriesApi<SeriesType>).options().priceScaleId !== id) (s as ISeriesApi<SeriesType>).applyOptions({ priceScaleId: id });
      }
    }
    // "Scale price chart only": the renderer leaves its pane 0 out of the
    // price autoscale; the price pane may be another pane.
    if (this.leftOutOfAutoscale(ownScale) && !this.rendererOverlay) {
      for (const s of series) (s as ISeriesApi<SeriesType>).applyOptions({ autoscaleInfoProvider: () => null });
    }
    let k = 0;
    let a = plotCount;
    for (const { def, style } of drawn) {
      const anchored = ANCHOR_STYLES.has(style);
      const s = series[anchored ? a++ : k++] as ISeriesApi<SeriesType> | undefined;
      if (!s) continue;
      const data = plots[def.id];
      // Selection markers: the plot's own points (one per bar, no gap points).
      this.plotSeries.push({ series: s, data: result.plots?.[def.id] ?? data });
      const color = overrides[def.id].color ?? def.color ?? '#2962FF';
      // Plot-type menu "Price line".
      if (this.frame.styles[def.id]?.priceLine) applyChanged(s, { priceLineVisible: true, priceLineColor: color });
      if (anchored) continue;
      if (ownScale) this.applyOwnScale(s, entry);
      const cols = columns.get(def.id);
      if (cols) {
        const primitive = new VolumeColumnsPrimitive(cols.points, cols.base, this.frame.bars as { time: number; volume?: number }[]);
        s.attachPrimitive(primitive as ISeriesPrimitive<Time>);
        this.detachers.push(() => s.detachPrimitive(primitive as ISeriesPrimitive<Time>));
      }
      if (style === 'stepline_diamond') {
        const points = data.filter((d) => d.value != null && !Number.isNaN(d.value));
        const primitive = new StepDiamondsPrimitive(points, color, overrides[def.id].lineWidth ?? def.lineWidth ?? 1);
        s.attachPrimitive(primitive as ISeriesPrimitive<Time>);
        this.detachers.push(() => s.detachPrimitive(primitive as ISeriesPrimitive<Time>));
      }
      // Fundamentals metrics: the value labels under the steps of their plot.
      const labels = (result as { fundamentalLabels?: Record<string, FundamentalLabel[]> }).fundamentalLabels?.[def.id];
      if (labels?.length) {
        const font = this.chart.options().layout.fontFamily;
        const primitive = new FundamentalLabelsPrimitive(labels, uiTheme() === 'light' ? '#0F0F0F' : '#DBDBDB', font);
        s.attachPrimitive(primitive as ISeriesPrimitive<Time>);
        this.detachers.push(() => s.detachPrimitive(primitive as ISeriesPrimitive<Time>));
      }
    }
    // Volume profile studies: their profiles on the price pane, with the main series.
    const vbp = (result as { vbp?: VbpDraw }).vbp;
    const main = this.mainSeries();
    if (vbp && main) {
      const primitive = new VbpPrimitive(vbp, this.frame.bars.map((b) => b.time as unknown as number), this.plotLabel);
      main.attachPrimitive(primitive as ISeriesPrimitive<Time>);
      this.detachers.push(() => main.detachPrimitive(primitive as ISeriesPrimitive<Time>));
    }
    // Time price opportunity studies.
    const tpo = (result as { tpo?: TpoDraw }).tpo;
    if (tpo && main) {
      const primitive = new TpoPrimitive(tpo, this.frame.bars.map((b) => b.time as unknown as number), uiTheme() !== 'light');
      main.attachPrimitive(primitive as ISeriesPrimitive<Time>);
      this.tpoPrimitive = primitive;
      this.detachers.push(() => {
        main.detachPrimitive(primitive as ISeriesPrimitive<Time>);
        if (this.tpoPrimitive === primitive) this.tpoPrimitive = null;
      });
    }
    if (this.selectionBg) this.attachMarkers();
  }

  /** The renderer's plot visibility rule (with the overrides passed to it). */
  private drawnByRenderer(def: PlotConfig, ov: PlotOverride, result: any): boolean {
    if (ov.visible !== undefined) return ov.visible;
    if (def.display === 'none' || def.display === 'data_window' || def.display === 'status_line') return false;
    if (def.visible === undefined || typeof def.visible === 'boolean') return def.visible ?? true;
    if (this.frame.inputs[def.visible] !== undefined) return Boolean(this.frame.inputs[def.visible]);
    if (result.visibility?.[def.visible] !== undefined) return Boolean(result.visibility[def.visible]);
    return (result.plots?.[def.id] ?? []).some((p: PlotPoint) => p.value != null && !Number.isNaN(p.value));
  }

  /** Margins of the study's scale on no scale: the pane's (reference), or the ones its script declares
   *  (`scale_margins`) when it is over the series (the reference applies a study's own margins there only). */
  private noScaleMargins(entry: IndicatorRegistryEntry): { top: number; bottom: number } {
    const pane = this.chart.options().overlayPriceScales.scaleMargins;
    const declared = (entry.metadata as { scaleMargins?: { top?: number; bottom?: number } } | undefined)?.scaleMargins;
    if (!declared || !this.pricePane) return { top: pane.top, bottom: pane.bottom };
    return { top: declared.top ?? pane.top, bottom: declared.bottom ?? pane.bottom };
  }

  /** Pin a plot series to the entry's dedicated hidden scale when its
   *  metadata asks for one (`ownScaleId`) — Volume draws inside the
   *  price pane but on its own axis pinned to the bottom quarter, never on
   *  the symbol scale. */
  private applyOwnScale(series: ISeriesApi<SeriesType>, entry: IndicatorRegistryEntry): void {
    const md = entry.metadata as OwnScaleMeta | undefined;
    if (!md?.ownScaleId) return;
    // The scale is hidden, so a last-value badge would print raw volume
    // numbers onto the PRICE axis strip — always off, whatever the
    // "Indicators and financials" setting says.
    applyChanged(series, { priceScaleId: md.ownScaleId, lastValueVisible: false });
    applyChanged(series.priceScale(), { scaleMargins: md.ownScaleMargins ?? { top: 0.75, bottom: 0 }, visible: false });
  }

  /** Time price opportunity study: its drawn profiles. */
  private tpoPrimitive: TpoPrimitive | null = null;

  /** The TPO block at media point (x, y) of the price pane, or null. */
  tpoBlockAt(x: number, y: number): TpoBlockHit | null {
    return this.tpoPrimitive?.blockAt(x, y) ?? null;
  }

  /** True when `s` is one of this study's series. */
  ownsSeries(s: ISeriesApi<SeriesType>): boolean {
    return this.allSeries().includes(s);
  }

  private allSeries(): ISeriesApi<SeriesType>[] {
    return [...(this.renderer?.series() ?? []), ...this.extraSeries] as ISeriesApi<SeriesType>[];
  }

  /** "Scale price chart only" on the main series' scale `scaleId` (null =
   *  off): series of this study on that scale leave its auto-scale at the next draw. False when nothing changed. */
  setSeriesOnlyScale(scaleId: string | null): boolean {
    if (scaleId === this.seriesOnlyScale) return false;
    this.seriesOnlyScale = scaleId;
    return true;
  }

  /** Study selected (markers on every drawn plot) or not (null). */
  setSelected(bgAt: BackgroundAt | null): void {
    this.detachMarkers();
    this.selectionBg = bgAt;
    if (bgAt) this.attachMarkers();
  }

  private attachMarkers(): void {
    const bgAt = this.selectionBg;
    if (!bgAt) return;
    for (const { series, data } of this.plotSeries) {
      const valueAt = (i: number): number | null => {
        // Plot points are one per bar in bar order: point i is bar i when
        // its time maps back to index i.
        const pt = data[i];
        if (!pt || pt.value == null || Number.isNaN(pt.value)) return null;
        return this.chart.timeScale().timeToIndex(pt.time as unknown as Time) === i ? pt.value : null;
      };
      const m = new SelectionMarkers(valueAt, bgAt);
      series.attachPrimitive(m);
      this.markerDetachers.push(() => series.detachPrimitive(m));
    }
  }

  private detachMarkers(): void {
    for (const d of this.markerDetachers.splice(0)) {
      try { d(); } catch { /* series already gone */ }
    }
  }

  /** First series this layer drew in its pane (its plots' price scale), or
   *  null. Price-pane series of a study in its own pane (force_overlay
   *  output) are skipped. */
  firstSeries(): ISeriesApi<SeriesType> | null {
    // A series being removed has no pane any more: removing a series fires a
    // crosshair move (the hover handlers come here) while the others still
    // wait for their removal; throwing there would stop the removal halfway.
    return this.allSeries().find((s) => {
      try { return s.getPane().paneIndex() === this.paneIndex; } catch { return false; }
    }) ?? null;
  }

  /** Tear down every series + primitive this layer owns. */
  clear(): void {
    this.detachMarkers();
    this.plotSeries = [];
    this.removeExtras();
    try { this.renderer?.clear(); } catch { /* chart already torn down */ }
  }

  private removeExtras(): void {
    for (const detach of this.detachers.splice(0)) {
      try { detach(); } catch { /* series already gone */ }
    }
    for (const s of this.extraSeries.splice(0)) {
      try { this.chart.removeSeries(s); } catch { /* already removed */ }
    }
  }
}
