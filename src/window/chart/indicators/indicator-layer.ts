/*
 * IndicatorLayer — ONE indicator-registry entry on an existing chart, scoped to a single pane: one layer == one
 * active indicator instance, so several indicators coexist without clobbering each other.
 *
 * The layer owns the study's last result and the settings it was made with, and decides when it is calculated and
 * when it is drawn. The two jobs are done beside it: StudyCalculation (study-calculation.ts) asks for the result,
 * in a worker or in the page, and StudyDrawing (study-drawing.ts) draws it on the chart. They meet here only: a
 * result goes into `draw`, the chart objects are updated. The layer also reads the result for the legend values, the
 * bar inspector and the CSV export.
 */
import type { IChartApi, ISeriesApi, SeriesType } from 'lightweight-charts';
import type { Bar, PlotConfig } from 'oakscriptjs';
import type { StudyChart } from './script-chart';
import type { IndicatorRegistryEntry } from 'lightweight-charts-indicators';
import type { PlotDefaultVisible, PlotPalette } from './volume';
import type { BackgroundAt } from '../selection-markers';
import type { OtherSymbolBars } from './other-symbols';
import type { TpoBlockHit } from '../profiles/tpo-primitive';
import { indexOfTime, lastAtOrBefore } from '../../../data/bars/time-search';
import type { DrawWindow } from './draw-window';
import { opaqueColor } from '../canvas-util';
import { StudyCalculation, type StudyChartState, type StudyVisibleRange } from './study-calculation';
import { StudyDrawing, plotPaletteOverride, plotShown, type IndicatorStyleOverrides, type PlotPoint } from './study-drawing';
import type { StudyError } from './study-error';

export { studyJobKey, type StudyCalcContext, type StudyChartState, type StudyVisibleRange } from './study-calculation';
export type { IndicatorStyleOverrides, PlotStyleOverride } from './study-drawing';
export type { StudyError } from './study-error';

/** One legend cell: a plot's current value coloured by the plot's own colour. */
/** `index`: the plot's position in the entry's plotConfig (alert operands
 *  name a plot by it; the legend skips hidden plots). `title`: the plot's
 *  name (the data window's row label). */
export type IndicatorLegendPlot = { color: string; value: number; index: number; title?: string };

/** Each list's point on the legend's bar: the bar at `time`, else (no time, or a time past the result) the newest bar
 *  the result has a point on, up to the last bar `lastBar` (points drawn ahead of the bars do not count). Found by
 *  time, not by position: a script's plot has no point on the bars where it has no value (an average's first bars),
 *  so the plot lists of one study differ in length. */
export function legendPoints<P extends { time: unknown }>(
  lists: ReadonlyArray<readonly P[] | undefined>,
  time: number | undefined,
  lastBar: number,
): (P | undefined)[] {
  let newest = -Infinity;
  for (const list of lists) {
    if (!list?.length) continue;
    const i = lastAtOrBefore(list, lastBar);
    if (i >= 0) newest = Math.max(newest, list[i].time as number);
  }
  const at = time != null && time < newest ? time : newest;
  return lists.map((list) => {
    const i = list?.length ? indexOfTime(list, at) : -1;
    return i >= 0 ? list![i] : undefined;
  });
}

type LegendCandle = { time: number; open: number; high: number; low: number; close: number; color?: string };

/** The candles' values at `time` (or their last candle), after the plots as the reference lists them: open, high,
 *  low and close of each, in its colour (#383). A candle output hidden in the Style tab is out of the result already. */
export function candleLegendValues(
  map: Record<string, LegendCandle[]> | undefined,
  decls: ReadonlyArray<{ id: string; color?: string }>,
  time: number | undefined,
  first: number,
): IndicatorLegendPlot[] {
  const out: IndicatorLegendPlot[] = [];
  for (const [k, decl] of decls.entries()) {
    const list = map?.[decl.id];
    if (!list?.length) continue;
    const i = time == null ? list.length - 1 : indexOfTime(list, time);
    const c = i >= 0 ? list[i] : undefined;
    if (!c) continue;
    const color = opaqueColor(c.color ?? decl.color ?? '#787b86');
    [c.open, c.high, c.low, c.close].forEach((value, j) => out.push({ color, value, index: first + k * 4 + j }));
  }
  return out;
}

export class IndicatorLayer {
  private readonly calc: StudyCalculation;
  private readonly drawing: StudyDrawing;
  // Retained so the legend can read per-plot values at the crosshair time even
  // when the study isn't (re)drawing (e.g. hidden), and so the study can be
  // redrawn without recomputing it.
  private entry: IndicatorRegistryEntry | null = null;
  private lastResult: any = null;
  private lastInputs: Record<string, unknown> = {};
  private lastBars: Bar[] = [];
  private lastDraw = false;
  // Retained so the legend reflects per-plot colour/visibility overrides even
  // between redraws.
  private lastStyles: IndicatorStyleOverrides = {};

  constructor(chart: IChartApi, paneIndex: number, chartId = "", studyId?: string) {
    this.drawing = new StudyDrawing(chart, paneIndex);
    this.calc = new StudyCalculation(chartId, studyId);
  }

  setLastValueVisible(v: boolean): void {
    this.drawing.setLastValueVisible(v);
  }

  /** Plot-name labels next to the price labels (the global "Name" option AND
   *  the study's "Labels on price scale"). */
  setNameLabelsVisible(v: boolean): void {
    this.drawing.setNameLabelsVisible(v);
  }

  /** The chart the study is on: the calculation reads it, the drawing takes its trading calendar. */
  setScriptChart(chart: StudyChart | undefined): void {
    this.calc.setScriptChart(chart);
    this.drawing.setScriptChart(chart);
  }

  setChartState(state: StudyChartState): void {
    this.calc.setChartState(state);
  }

  setVisibleRange(range: StudyVisibleRange): void {
    this.calc.setVisibleRange(range);
  }

  /** The study was last given these bars. */
  holdsBars(bars: readonly Bar[]): boolean {
    return this.lastBars === bars;
  }
  /** Draw in another window; `redraw`: the last result now, keeping the series drawn (no calculation). */
  setDrawWindow(win: DrawWindow | null, redraw = true): void {
    if (!this.drawing.setDrawWindow(win)) return;
    if (redraw && this.entry && this.lastResult && this.lastDraw) this.drawing.inPreservedPane(() => this.draw(true));
  }

  /** The chart shows Volume Candles: column plots take the widths of the candles (applied at the next draw). */
  setVolumeCandles(on: boolean): void {
    this.drawing.setVolumeCandles(on);
  }

  /** Values of another source of the chart named by a source input (study on study), aligned with the bars;
   *  null = not a source of the chart (the calculation reads close). */
  setSourceValues(fn: ((name: string, bars: Bar[]) => ArrayLike<number> | null) | null): void {
    this.calc.setSourceValues(fn);
  }
  /** Version of the values of another source of the chart (null: not known, read them); given to user scripts, which
   *  calculate again only when it moves. */
  setSourceVersions(fn: ((name: string) => string | null) | null): void {
    this.calc.setSourceVersions(fn);
  }

  setOtherSymbols(store: OtherSymbolBars | null): void {
    this.calc.setOtherSymbols(store);
  }

  private plotDefsMemo: { plots: IndicatorRegistryEntry['plotConfig']; key: string; defs: IndicatorRegistryEntry['plotConfig'] } | null = null;

  /** The study's plots as this chart draws them: a script's plot takes the colour of its run on this chart's symbol
   *  (the compile step declares the plots on a stand-in symbol, #454); the Style tab colour still wins. */
  plotDefs(): IndicatorRegistryEntry['plotConfig'] {
    const plots = this.entry?.plotConfig ?? [];
    const colors = (this.lastResult as { plotColors?: Record<string, string> } | null)?.plotColors;
    if (!colors || !plots.some((d) => colors[d.id] !== undefined && colors[d.id] !== d.color)) return plots;
    // One list while the colours stay: a live update brings the same colours in a new object.
    const key = JSON.stringify(colors);
    const memo = this.plotDefsMemo;
    if (memo?.plots === plots && memo.key === key) return memo.defs;
    const defs = plots.map((d) => (colors[d.id] !== undefined && colors[d.id] !== d.color ? { ...d, color: colors[d.id] } : d));
    this.plotDefsMemo = { plots, key, defs };
    return defs;
  }

  /** Points of plot `index` (plotConfig order) of the last calculation, null before one. */
  plotPoints(index: number): ReadonlyArray<{ time: unknown; value?: number | null }> | null {
    const def = this.entry?.plotConfig[index];
    if (!def || !this.lastResult) return null;
    return (this.lastResult.plots?.[def.id] as { time: unknown; value?: number | null }[] | undefined) ?? [];
  }

  /** Why the study's last calculation failed (legend status), null when it did not. */
  studyError(): StudyError | null {
    return this.calc.error;
  }

  /** The study waits for its data (legend status: loading eye, values not available). */
  studyLoading(): boolean {
    return this.calc.loading;
  }

  /** Keys (`symbol|interval`) of the other symbols the last calculation read. */
  symbolsUsed(): ReadonlySet<string> {
    return this.calc.symbolsUsed();
  }

  /** The chart's main price series (markers next to the bars, bar colours). */
  setMainSeries(get: () => ISeriesApi<SeriesType> | null): void {
    this.drawing.setMainSeries(get);
  }

  /** Per-study options, applied to the plot series at the next render. */
  setPlotOptions(o: { labelsOnScale: boolean; precision: number | null }): void {
    this.drawing.setPlotOptions(o);
  }

  /** Scale of its own (hidden, over the whole pane) for a study that shares
   *  a pane whose scale shows other values; null = the pane's scale. `axis`:
   *  a side scale with its axis ("left" / "right"). `pinned`: the study is
   *  pinned to a scale (its metadata's own scale is not used). */
  setDetachedScale(id: string | null, axis = false, pinned = false): void {
    this.drawing.setDetachedScale(id, axis, pinned);
  }

  /** The pane moved (Settings pane controls: move up / down). */
  setPaneIndex(i: number): void {
    this.drawing.setPaneIndex(i);
  }

  /** Drawn in the price pane (over the main series, on its scale) or in a
   *  study pane; `scaleIds` reads the main series' scale and the side of the
   *  study panes' own scales. */
  setPricePane(on: boolean, scaleIds: () => { price: string; pane: string }): void {
    this.drawing.setPricePane(on, scaleIds);
  }

  /** Recompute the study and (when `draw`) redraw it for the given bars.
   *  `styles` carries the user's per-plot colour/width/visibility overrides
   *  (Settings → Style); empty = registry defaults. `live`: only the newest
   *  bars changed, the drawn series are kept and take the new points (a full
   *  redraw of every series per live update was 10-200 ms on long histories). `calculate` false: a study that is not
   *  drawn and that nothing reads does not calculate (hidden studies kept the CPU busy on every live update); its
   *  result is calculated when it is read (`ensureResult`) or drawn again. */
  render(
    entry: IndicatorRegistryEntry,
    bars: Bar[],
    inputs: Record<string, unknown>,
    draw = true,
    styles: IndicatorStyleOverrides = {},
    live = false,
    calculate = true,
  ): void {
    this.drawing.inPreservedPane(() => {
      const drewBefore = this.lastDraw && this.entry === entry;
      // Same study and settings, other bars (a load, a page of history, a Go to): the series drawn take the new
      // points. Removing and adding them again rebuilt the time scale over every bar each time, seconds on a long
      // history (.tmp/goto-window, 12/11/2026).
      const settings = draw ? JSON.stringify([inputs, styles]) : null;
      const sameSettings = drewBefore && draw && settings === this.drawnSettings;
      this.entry = entry;
      this.lastInputs = inputs;
      this.lastStyles = styles;
      this.lastBars = bars;
      this.lastDraw = draw;
      this.stale = !calculate;
      this.calc.workerResult = null;
      if (calculate) this.lastResult = bars.length ? this.calc.calculate(entry, bars, inputs, styles, live) : null;
      else { this.lastResult = null; this.calc.skip(); }
      this.calc.noteResult();
      // A live update while the worker calculates: the result drawn stays as it is.
      if (live && drewBefore && draw && this.calc.workerResult !== null && this.calc.workerResult === this.drawnWorkerResult) return;
      this.draw(live || sameSettings);
      this.drawnWorkerResult = draw ? this.calc.workerResult : null;
      this.drawnSettings = settings;
    });
  }
  /** Inputs and styles of the last drawn render (null: not drawn). */
  private drawnSettings: string | null = null;

  /** The last render did not calculate. */
  private stale = false;
  /** Calculate the result the last render skipped (another study reads it), without drawing. */
  ensureResult(): void {
    if (!this.stale || !this.entry) return;
    this.stale = false;
    this.lastResult = this.lastBars.length ? this.calc.calculate(this.entry, this.lastBars, this.lastInputs, this.lastStyles) : null;
    this.calc.noteResult();
  }

  /** Version of the values `plotPoints` gives: the same while they cannot have changed (study on study, #448). */
  resultVersion(): number {
    return this.calc.resultVersion();
  }

  /** The worker's result the last draw showed (null: not a worker result, or not drawn). */
  private drawnWorkerResult: unknown = null;
  /** The worker's result arrived: the chart draws the study again (`live`: it was asked for a live update). */
  setOnCalculated(fn: ((live: boolean) => void) | null): void {
    this.calc.setOnCalculated(fn);
  }

  /** A live update starts the study's worker calculation (without drawing): true when one runs now, whose result the
   *  update waits for (IndicatorController.whenLiveCalculated). */
  startLiveJob(entry: IndicatorRegistryEntry, bars: Bar[], inputs: Record<string, unknown>, styles: IndicatorStyleOverrides): boolean {
    return this.calc.startLiveJob(entry, bars, inputs, styles);
  }

  /** Redraw the last result without recomputing it (main series replaced,
   *  "Scale price chart only" changed). */
  redraw(): void {
    if (!this.entry) return;
    this.drawing.inPreservedPane(() => this.draw());
  }

  /** Draw the last result (nothing when not drawn or when it failed).
   *  `reuseSeries`: keep the series of the previous draw (live update). */
  private draw(reuseSeries = false): void {
    const failed = this.drawing.draw(
      { entry: this.entry, result: this.lastResult, shown: this.lastDraw, bars: this.lastBars, inputs: this.lastInputs, styles: this.lastStyles, plotDefs: () => this.plotDefs() },
      reuseSeries,
    );
    // A result the chart refused: the legend shows it as the study's error, until the next calculation.
    if (failed) this.calc.error = failed;
  }

  /** The TPO block at media point (x, y) of the price pane, or null. */
  tpoBlockAt(x: number, y: number): TpoBlockHit | null {
    return this.drawing.tpoBlockAt(x, y);
  }

  /** True when `s` is one of this study's series. */
  ownsSeries(s: ISeriesApi<SeriesType>): boolean {
    return this.drawing.ownsSeries(s);
  }

  /** "Scale price chart only" on the main series' scale `scaleId` (null =
   *  off): series of this study on that scale leave its auto-scale. */
  setSeriesOnlyScale(scaleId: string | null): void {
    if (this.drawing.setSeriesOnlyScale(scaleId)) this.redraw();
  }

  /** Study selected (markers on every drawn plot) or not (null). */
  setSelected(bgAt: BackgroundAt | null): void {
    this.drawing.setSelected(bgAt);
  }

  /** First series this layer drew in its pane (its plots' price scale), or
   *  null. Price-pane series of a study in its own pane (force_overlay
   *  output) are skipped. */
  firstSeries(): ISeriesApi<SeriesType> | null {
    return this.drawing.firstSeries();
  }

  /** The study's drawn plots for "Download chart data": plot title and
   *  values by bar time (the plots the chart shows; hidden ones excluded). */
  exportPlots(): { title: string; values: Map<number, number> }[] {
    const entry = this.entry;
    const result = this.lastResult;
    if (!entry || !result?.plots) return [];
    const out: { title: string; values: Map<number, number> }[] = [];
    for (const plotDef of entry.plotConfig) {
      const data: PlotPoint[] | undefined = result.plots[plotDef.id];
      if (!data || data.length === 0) continue;
      if (!this.isPlotVisible(plotDef, result, this.lastInputs)) continue;
      if (!plotShown(plotDef as PlotDefaultVisible, this.lastStyles[plotDef.id])) continue;
      const values = new Map<number, number>();
      for (const p of data) {
        const v = (p as { value?: number }).value;
        if (v != null) values.set(p.time as number, v);
      }
      out.push({ title: plotDef.title || plotDef.id, values });
    }
    return out;
  }

  /** Every plot of the last calculation at bar `time` (Script Lab's bar inspector, #444): title, value (NaN: none at
   *  that bar), colour, and whether the chart draws it; hidden plots included, a script's debug values among them. */
  inspectPlots(time: number): { title: string; value: number; color: string; shown: boolean }[] {
    const entry = this.entry;
    const result = this.lastResult;
    if (!entry || !result?.plots) return [];
    const out: { title: string; value: number; color: string; shown: boolean }[] = [];
    for (const plotDef of this.plotDefs()) {
      const data: PlotPoint[] | undefined = result.plots[plotDef.id];
      const i = data?.length ? indexOfTime(data, time) : -1;
      const point = i >= 0 ? (data![i] as { value?: number | null; color?: string }) : undefined;
      const value = point?.value;
      out.push({
        title: plotDef.title || plotDef.id,
        value: typeof value === 'number' ? value : NaN,
        color: point?.color ?? plotDef.color ?? '#787b86',
        shown: plotDef.display !== 'none' && this.isPlotVisible(plotDef, result, this.lastInputs) && plotShown(plotDef as PlotDefaultVisible, this.lastStyles[plotDef.id]),
      });
    }
    return out;
  }

  /** The study's legend title (short name preferred), e.g. "RSI", "SMA". */
  get title(): string {
    if (!this.entry) return '';
    return this.entry.metadata?.shortTitle || this.entry.shortName || this.entry.name;
  }

  /** Per-plot current values at `time` (or the latest bar), each coloured by
   *  its plot's configured colour — the study legend's value cells.  Only
   *  visible, finite-valued line/area/histogram plots are returned (crosses and
   *  hidden plots are skipped). */
  legendPlots(time?: number, withNa = false): IndicatorLegendPlot[] {
    const entry = this.entry;
    const result = this.lastResult;
    // Loading without values yet (legend): every shown plot, its value not available.
    const loadingPlots = (): IndicatorLegendPlot[] =>
      withNa && entry && this.calc.loading
        ? this.plotDefs().flatMap((p, index) =>
            p.display !== 'none' && (p.style ?? 'line') !== 'cross' && plotShown(p as PlotDefaultVisible, this.lastStyles[p.id]) ? [{ color: p.color ?? '#787b86', value: NaN, index, title: p.title || p.id }] : [],
          )
        : [];
    if (!entry || !result?.plots) return loadingPlots();
    const candles = this.legendCandles(time, entry.plotConfig.length);
    if (!entry.plotConfig.some((p) => result.plots[p.id]?.length)) return candles.length ? candles : loadingPlots();
    const defs = this.plotDefs();
    const lastBar = this.lastBars.length ? (this.lastBars[this.lastBars.length - 1].time as unknown as number) : Infinity;
    const points = legendPoints(defs.map((p) => result.plots[p.id] as Array<{ time: number; value: number }> | undefined), time, lastBar);
    const out: IndicatorLegendPlot[] = [];
    for (const [index, p] of defs.entries()) {
      const style = this.lastStyles[p.id]?.plotType ?? p.style ?? 'line';
      if (style === 'cross') continue;
      if (!this.isPlotVisible(p, result, this.lastInputs)) continue;
      const ov = this.lastStyles[p.id];
      if (!plotShown(p as PlotDefaultVisible, ov)) continue; // hidden via the Style tab
      const pt = points[index];
      const title = p.title || p.id;
      if (!pt || pt.value == null || Number.isNaN(pt.value)) {
        // The legend shows a value that is not available on this bar for a plot that has values (the other users
        // take values only); a plot without any value (a switched-off option) stays out.
        if (withNa && this.plotHasValues(result, p.id)) out.push({ color: ov?.color ?? p.color ?? '#787b86', value: NaN, index, title });
        continue;
      }
      // The value takes the bar's own plot colour (palette / per-point
      // colorer) with its transparency reset. Per-point colours also win on
      // the canvas, so the legend matches the drawn column.
      const own = (pt as { color?: string }).color;
      // a palette colour changed in the Style tab
      const mapped = own ? plotPaletteOverride(p as PlotConfig & PlotPalette, ov)?.[own] : undefined;
      const color = mapped ?? own ?? ov?.color ?? p.color ?? '#787b86';
      out.push({ color: opaqueColor(color), value: pt.value, index, title });
    }
    out.push(...candles);
    return out;
  }

  private legendCandles(time: number | undefined, first: number): IndicatorLegendPlot[] {
    return candleLegendValues(this.lastResult?.plotCandles, this.entry?.plotCandleConfig ?? [], time, first);
  }

  /** Tear down every series + primitive this layer owns. */
  clear(): void {
    this.drawing.clear();
  }

  /** Mirror of the reference renderer's plot-visibility gate. */
  /** Plot ids of a result that have at least one value (computed once per result). */
  private valuedPlots = new WeakMap<object, Set<string>>();
  private plotHasValues(result: any, id: string): boolean {
    let set = this.valuedPlots.get(result);
    if (!set) {
      set = new Set<string>();
      for (const [pid, pts] of Object.entries((result.plots ?? {}) as Record<string, Array<{ value?: number | null }>>)) {
        if (Array.isArray(pts) && pts.some((q) => q && q.value != null && !Number.isNaN(q.value))) set.add(pid);
      }
      this.valuedPlots.set(result, set);
    }
    return set.has(id);
  }

  private isPlotVisible(plotDef: any, result: any, inputs: Record<string, unknown>): boolean {
    // the Style tab check box first (a plot hidden by default can be shown)
    const ov = this.lastStyles[plotDef.id]?.visible;
    if (ov !== undefined) return ov;
    if (plotDef.display === 'none') return false;
    if (plotDef.visible === undefined) return true;
    if (typeof plotDef.visible === 'boolean') return plotDef.visible;
    if (typeof plotDef.visible === 'string') {
      if (inputs[plotDef.visible] !== undefined) return Boolean(inputs[plotDef.visible]);
      if (result.visibility?.[plotDef.visible] !== undefined) return Boolean(result.visibility[plotDef.visible]);
      const data = result.plots?.[plotDef.id];
      if (Array.isArray(data)) return data.some((p: any) => p.value != null && !Number.isNaN(p.value));
    }
    return true;
  }
}
