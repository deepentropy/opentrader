/*
 * StudyCalculation — asks for the result of ONE study on a chart and holds what came back: the chart context the
 * study reads, the choice between a worker (the indicator library's studies) and the page (the app's own studies,
 * user scripts, strategies), the one-job-at-a-time queue of the worker with its live pace and its deltas, the
 * symbols the study read, and its status (failed, loading).
 *
 * It never touches the chart: IndicatorLayer hands the result to StudyDrawing.
 */
import { setSourceResolver, type Bar } from 'oakscriptjs';
import type { StudyChart } from './script-chart';
import type { ChartContext as IndicatorChartContext, IndicatorRegistryEntry } from 'lightweight-charts-indicators';
import type { PlotPalette } from './volume';
import { applyOpacity } from 'lightweight-charts-drawing/core/color';
import { restoreTimes, scriptBars } from '../../../backtester/oakscript';
import { isStrategyId } from './strategy-entries';
import type { OtherSymbolBars } from './other-symbols';
// From oakscriptjs (the indicator library re-exports it): this module stays out of the library's chunk.
import { MissingSymbolDataError } from 'oakscriptjs/script';
import type { ChartEvent } from '../../../data/datafeed';
import type { Fundamentals } from '../../../data/fundamentals';
import type { ScriptChartType } from '../chart-types';
import { isLibraryEntry } from './registry';
import { isUserIndicatorId } from './user-scripts';
import { calculateInWorker, studyWorkersAvailable } from './study-worker-host';
import { ACCESSORS, applyDelta, callKey, jobChanges, shareStrings, type SentState, type StudyCall, type StudyJob } from './study-worker-types';
import { lastAtOrBefore, lowerBound } from '../../../data/bars/time-search';
import { fromPost, packPlots, withField } from './packed-points';
import { callAnswered, chartContextKey, seriesOf } from './symbol-requests';
import { serverNow } from '../../../data/server-clock';
import { barsSignature, resultChanged, resultVersion, valuesSignature } from './study-signatures';
import { livePause } from './live-pace';
import { INVALID_SYMBOL, studyErrorOf, type StudyError } from './study-error';
import type { IndicatorStyleOverrides, PlotPoint } from './study-drawing';

/** Palette plots: each point's colour from its `paletteIndex` (the Style tab
 *  colours, else the palette's) at the palette transparency. Returns a copy of
 *  the result; the study's own result objects are left untouched. */
function withPaletteColors(entry: IndicatorRegistryEntry, result: any, styles: IndicatorStyleOverrides): any {
  let out = result;
  for (const p of entry.plotConfig as (IndicatorRegistryEntry["plotConfig"][number] & PlotPalette)[]) {
    const pts = result?.plots?.[p.id] as (PlotPoint & { paletteIndex?: number })[] | undefined;
    // a plain colour list (library / script plots) is recoloured by the renderer (plotPaletteOverride)
    if (!p.palette || !pts || typeof p.palette[0] === 'string') continue;
    const colors = (p.palette as { name: string; color: string }[]).map((c, i) => styles[p.id]?.palette?.[i] ?? c.color);
    const opacity = 100 - (p.paletteTransparency ?? 0);
    const shaded = colors.map((c) => (c.startsWith("#") && c.length === 7 ? applyOpacity(c, opacity) : c));
    if (out === result) out = { ...result, plots: { ...result.plots } };
    // A packed plot takes a colour column of its own: no point is made.
    out.plots[p.id] = withField(pts, 'color', 'paletteIndex', (ix) => (ix != null ? shaded[ix as number] || undefined : undefined));
  }
  return out;
}

/** Third argument of `calculate`: the chart context (what the library indicators and the OakScript scripts
 *  read) with the state of the newest bar, plus what the app's own entries need. `heikinAshi`: the chart shows
 *  Heikin Ashi bars (strategies run on them). */
export type StudyCalcContext = StudyChart & Pick<IndicatorChartContext, 'leftVisibleBarTime' | 'rightVisibleBarTime'> & {
  chartId: string;
  studyId?: string;
  heikinAshi?: boolean;
  /** Bars of the chart symbol on a lower timeframe in the chart's session, loaded back to `from` (seconds; the
   *  profile studies); undefined while they load. */
  lowerBars?: (resolution: string, from: number) => Bar[] | undefined;
  /** Dividends, splits and earnings of the chart symbol; undefined while they load. */
  chartEvents?: () => ChartEvent[] | undefined;
  /** Financial statement items of a symbol (the chart's when empty): undefined while they load, null when it has
   *  none. */
  fundamentals?: (symbol: string) => Fundamentals | null | undefined;
  /** Version of the values of another source of the chart a source input names (null: not known): a user script
   *  reads them again only when it moves (#448). */
  sourceVersion?: (name: string) => string | null;
};
/** Chart type (`chartType`: as scripts name it, `chart.is_*`) and state of the newest bar, read at each calculation.
 *  `realtime`: it is still forming;
 *  `lastBarNew`: this is its first update. */
export type StudyChartState = () => { heikinAshi: boolean; chartType?: ScriptChartType; realtime: boolean; lastBarConfirmed: boolean; lastBarNew: boolean };
/** Times (chart bar times) of the first and last bars visible on the chart; null = not known. */
export type StudyVisibleRange = () => { from: number; to: number } | null;

/** What a study shows while its first result is calculated in the worker (or its data loads): loading. */
const PENDING_RESULT = { plots: {}, pending: true };

/** Worker calculations of a study: the result of `key`, the request waiting while one runs, the accessor calls its
 *  runs made. */
type OffThreadRun = {
  key: string | null;
  result: unknown;
  error: StudyError | null;
  /** Symbol, interval and session the result is for. */
  series: string;
  running: boolean;
  queued: { job: StudyWork; key: string; series: string; live: boolean } | null;
  calls: StudyCall[];
  /** Series and inputs `calls` were made on. */
  scope: { series: string; inputs: string } | null;
  /** Calls were dropped: the next job sends everything, the worker must not answer them with the data it holds. */
  resend: boolean;
  /** Job id of the last whole result the worker gave, and that result (its next one may be the changes from it). */
  version: number | null;
  raw: unknown;
  /** Worker the study's jobs go to (it keeps the study's last result). */
  slot: number | undefined;
  /** A live update does not calculate before this time (performance.now()): see live-pace.ts. */
  liveAfter: number;
  /** Timer that starts the queued live update at `liveAfter`. */
  liveTimer: ReturnType<typeof setTimeout> | null;
  /** What the worker holds for the study: the next job sends the changes only (#255). */
  sent: SentState;
};
/** Result versions of the layers (IndicatorLayer.resultVersion), unique across layers: a study removed and added
 *  again does not give a version seen before. */
let resultVersionSeq = 0;
/** A job before it is sent: the whole bars and accessor values (runOffThread sends what changed). */
type StudyWork = Omit<StudyJob, 'id' | 'kind' | 'prev' | 'barsFrom' | 'data'> & { data: Record<string, unknown> };

/** What a worker calculation of a study was asked for: its bars, inputs and chart context (`chart`: the context's
 *  values, without the clock) before the data it reads. */
export function studyJobKey(bars: ArrayLike<Bar>, inputsKey: string, chart: Record<string, unknown>): string {
  return `${barsSignature(bars)}|${inputsKey}|${chartContextKey(chart)}`;
}

function isBar(v: object): v is Bar {
  return typeof (v as Bar).close === 'number' && typeof (v as Bar).time === 'number';
}

const signatures = new WeakMap<object, string>();
/** Change detector of the data an accessor or a source gives: bars and values by checksum, the other data (symbol
 *  info, events, fundamentals) by content. */
function valueSignature(v: unknown): string {
  if (v === undefined) return '-';
  if (v === null || typeof v !== 'object') return String(v);
  const list = v as ArrayLike<unknown>;
  if (typeof list.length === 'number' && (Array.isArray(v) || ArrayBuffer.isView(v))) {
    const first = list[0];
    return first !== null && typeof first === 'object' ? (isBar(first) ? barsSignature(list as ArrayLike<Bar>) : JSON.stringify(v)) : valuesSignature(list);
  }
  let sig = signatures.get(v);
  if (sig === undefined) signatures.set(v, (sig = JSON.stringify(v)));
  return sig;
}

/** Results already put back on the chart's bar times: a study may return its cached result again. */
const restored = new WeakSet<object>();

/** Index of the first bar at or after `time` (`after`), else of the last bar at or before it; -1 = none. */
function barIndexAt(bars: Bar[], time: number, after: boolean): number {
  if (!after) return lastAtOrBefore(bars, time);
  const i = lowerBound(bars, time);
  return i < bars.length ? i : -1;
}

/** The calculation of one study instance on one chart. */
export class StudyCalculation {
  /** Passed to `calculate` as a third argument: the chart context (timeframe, session...) and the chart id
   *  for studies with per-chart state. */
  private chartId: string;
  private scriptChart: StudyChart | undefined;
  private chartState: StudyChartState = () => ({ heikinAshi: false, realtime: false, lastBarConfirmed: true, lastBarNew: true });
  private visibleRange: StudyVisibleRange = () => null;
  /** Bars of other symbols (`bars` / `symbolInfo` of the chart context) and the ones the last calculation read. */
  private otherSymbols: OtherSymbolBars | null = null;
  private usedSymbols = new Set<string>();
  /** Why the last calculation failed (null = it did not). The layer notes a failed draw here too: the legend shows
   *  one status. */
  error: StudyError | null = null;
  /** The study waits for data (other symbols' bars, its first script run): the legend shows it loading. */
  loading = false;
  /** Study instance id ("rsi#2"): studies with run state keep one per instance. */
  private studyId: string | undefined;

  constructor(chartId: string, studyId: string | undefined) {
    this.chartId = chartId;
    this.studyId = studyId;
  }

  setScriptChart(chart: StudyChart | undefined): void {
    this.scriptChart = chart;
  }

  setChartState(state: StudyChartState): void {
    this.chartState = state;
  }

  setVisibleRange(range: StudyVisibleRange): void {
    this.visibleRange = range;
  }

  /** Values of another source of the chart named by a source input (study on study), aligned with the bars;
   *  null = not a source of the chart (the calculation reads close). */
  private sourceValues: ((name: string, bars: Bar[]) => ArrayLike<number> | null) | null = null;
  setSourceValues(fn: ((name: string, bars: Bar[]) => ArrayLike<number> | null) | null): void {
    this.sourceValues = fn;
  }
  /** Version of the values of another source of the chart (null: not known, read them); given to user scripts, which
   *  calculate again only when it moves. */
  private sourceVersions: ((name: string) => string | null) | null = null;
  setSourceVersions(fn: ((name: string) => string | null) | null): void {
    this.sourceVersions = fn;
  }

  setOtherSymbols(store: OtherSymbolBars | null): void {
    this.otherSymbols = store;
  }

  /** Keys (`symbol|interval`) of the other symbols the last calculation read. */
  symbolsUsed(): ReadonlySet<string> {
    return this.usedSymbols;
  }

  /** The result of the last calculation as the study gave it (before the drawing changes): its version tells the
   *  studies reading this one whether its values may have changed. */
  private calcRaw: unknown = null;
  private resultSeq = 0;
  private resultRawVersion = '';
  /** The layer took a result (or none): the version moves when the study gave another result (or changed it in
   *  place). */
  noteResult(): void {
    const v = resultVersion(this.calcRaw);
    if (v === this.resultRawVersion) return;
    this.resultRawVersion = v;
    this.resultSeq = ++resultVersionSeq;
  }
  /** Version of the values `plotPoints` gives: the same while they cannot have changed (study on study, #448). */
  resultVersion(): number {
    return this.resultSeq;
  }

  /** A render that does not calculate: no result is held and the status is cleared. */
  skip(): void {
    this.calcRaw = null;
    this.error = null;
    this.loading = false;
  }

  // ── Off the window's thread (study-calc.ts) ───────────────────────────
  /** Run state of the worker calculations (library studies). */
  private off: OffThreadRun = { key: null, result: null, error: null, series: '', running: false, queued: null, calls: [], scope: null, resend: false, version: null, raw: null, slot: undefined, liveAfter: 0, liveTimer: null, sent: { stateId: null, bars: null, data: new Map() } };
  /** The worker's result the last calculation gave (null: not a worker result). */
  workerResult: unknown = null;
  /** The worker's result arrived: the chart draws the study again (`live`: it was asked for a live update). */
  private calculated: ((live: boolean) => void) | null = null;
  setOnCalculated(fn: ((live: boolean) => void) | null): void {
    this.calculated = fn;
  }

  /** A live update starts the study's worker calculation (without drawing): true when one runs now, whose result the
   *  update waits for (IndicatorController.whenLiveCalculated). One that was running already counts: this one runs
   *  after it, and painting at once would draw every study again on each tick that comes meanwhile (#262). */
  startLiveJob(entry: IndicatorRegistryEntry, bars: Bar[], inputs: Record<string, unknown>, styles: IndicatorStyleOverrides): boolean {
    if (!bars.length || !this.calculatesOffThread(entry)) return false;
    this.calculate(entry, bars, inputs, styles, true);
    return this.off.running;
  }

  /** The indicator library's studies calculate in a worker (a strategy runs in the backtester, the app's own studies
   *  read the window's data). */
  private calculatesOffThread(entry: IndicatorRegistryEntry): boolean {
    return !!this.calculated && studyWorkersAvailable() && !isStrategyId(entry.id) && isLibraryEntry(entry);
  }

  /**
   * The study's result for these bars and inputs: the worker's when it calculated them, else it is asked for it (the
   * newest request waits while one runs) and the result before stays meanwhile on the same symbol and interval (a
   * live update, more history), the study shows loading on another one. The accessors the study called in its last
   * run are read here (their loads start, the symbols it reads are kept) and sent with the job.
   */
  private offThreadResult(entry: IndicatorRegistryEntry, bars: Bar[], inputs: Record<string, unknown>, ctx: StudyCalcContext, live: boolean): { result?: unknown; error?: StudyError } {
    const off = this.off;
    const plain: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(ctx)) if (typeof v !== 'function') plain[k] = v;
    const fns = ctx as unknown as Record<string, ((...a: unknown[]) => unknown) | undefined>;
    const accessors = ACCESSORS.filter((k) => typeof fns[k] === 'function');
    const series = seriesOf(ctx);
    const inputsKey = JSON.stringify(inputs);
    // On another series or with other inputs the study asks again: a call kept from the symbol before went on failing
    // the study (`<symbol>_OI` of a symbol without open interest, #411) and held that symbol's live updates. With
    // other inputs the data at hand stays (the study is not emptied while a length is edited).
    if (off.scope?.series !== series || off.scope.inputs !== inputsKey) {
      const before = off.calls;
      off.calls = off.scope?.series === series ? before.filter((c) => callAnswered(fns[c.kind], c.args)) : [];
      // The reads above are not the ones of this calculation.
      this.usedSymbols.clear();
      off.resend ||= off.calls.length < before.length;
      off.scope = { series, inputs: inputsKey };
    }
    const data: Record<string, unknown> = {};
    let key = studyJobKey(bars, inputsKey, plain);
    for (const c of off.calls) {
      const fn = fns[c.kind];
      if (!fn) continue;
      let v: unknown;
      try {
        v = fn(...c.args);
      } catch (err) {
        if (!(err instanceof MissingSymbolDataError)) throw err;
      }
      const ck = callKey(c.kind, c.args);
      key += `|${ck}=${valueSignature(v)}`;
      if (v !== undefined) data[ck] = v;
    }
    const sources: Record<string, ArrayLike<number>> = {};
    const values = this.sourceValues;
    if (values) {
      for (const v of Object.values(inputs)) {
        if (typeof v !== 'string' || v in sources) continue;
        const arr = values(v, bars);
        if (!arr) continue;
        sources[v] = arr;
        key += `|${v}=${valueSignature(arr)}`;
      }
    }
    if (off.key === key) {
      this.workerResult = off.result;
      return off.error ? { error: off.error } : { result: off.result ?? PENDING_RESULT };
    }
    const job: StudyWork = { entryId: entry.id, study: `${this.chartId}|${this.studyId ?? entry.id}`, base: null, bars, restamp: true, inputs, ctx: plain, accessors, data, sources };
    if (off.running) off.queued = { job, key, series, live };
    else if (live && (off.liveTimer || performance.now() < off.liveAfter)) {
      off.queued = { job, key, series, live };
      this.startQueuedLater(off);
    } else {
      // not a live update (bars, inputs, symbol): no pause
      if (off.liveTimer) clearTimeout(off.liveTimer);
      off.liveTimer = null;
      off.queued = null;
      this.runOffThread(job, key, series, live);
    }
    if (off.series !== series || off.result === null) return { result: PENDING_RESULT };
    this.workerResult = off.result;
    return off.error ? { error: off.error } : { result: off.result };
  }

  /**
   * Send a job: the bars and accessor values whole the first time, then only what changed since the job before (the
   * worker holds the rest): a live update sends the forming bar and the new ones (#255). The worker sends the changes
   * from the result held here (`base`) when it has it.
   */
  private runOffThread(job: StudyWork, key: string, series: string, live: boolean): void {
    const off = this.off;
    off.running = true;
    // This job's calls: another scope may replace the list meanwhile, what the job reports stays out of that one.
    const calls = off.calls;
    if (off.resend) off.sent.stateId = null;
    off.resend = false;
    const sent = { ...job, ...jobChanges(off.sent, job.bars, job.data, valueSignature), base: off.version };
    void calculateInWorker(sent, off.slot).then(({ reply, slot }) => {
      if (this.off !== off) return;
      off.running = false;
      off.slot = slot;
      // The worker holds this job's state now, unless it did not take it: the next job sends everything again.
      if (reply.retry) { off.sent.stateId = null; off.version = null; off.raw = null; }
      else off.sent.stateId = reply.id;
      // The new points only (a delta) or the whole result: each text once (also in the columns of the packed lists
      // it carries), the packed lists made again.
      shareStrings(reply.result, 6);
      reply.result = fromPost(reply.result);
      if (reply.base != null) {
        reply.result = reply.base === off.version && off.raw !== null ? applyDelta(reply.result, off.raw) : undefined;
        // The result it changed is not the one held here: ask again for a whole one.
        if (reply.result === undefined) { reply.retry = true; off.version = null; off.raw = null; }
      }
      if (!reply.retry && !reply.error && !reply.pending && reply.result !== undefined) {
        // Held packed (packed-points.ts): a plot sent whole is packed, one packed before took its changes in place.
        reply.result = packPlots(reply.result);
        off.version = reply.id;
        off.raw = reply.result;
        // Its changes may have come in place: the studies reading it see another version.
        resultChanged(reply.result);
      }
      for (const m of reply.missing) if (!calls.some((c) => c.kind === m.kind && callKey(c.kind, c.args) === callKey(m.kind, m.args))) calls.push(m);
      if (reply.retry) off.key = null;
      else if (reply.missing.length && !reply.error) {
        // It read data it was not given: the next calculation reads it and asks again (loading meanwhile).
        off.key = null;
        off.series = series;
        off.result = reply.result ?? PENDING_RESULT;
        off.error = null;
      } else {
        off.key = key;
        off.series = series;
        off.result = reply.error ? null : reply.pending ? PENDING_RESULT : reply.result;
        off.error = reply.error ? studyErrorOf(Object.assign(new Error(reply.error), { studyTitle: reply.errorTitle })) : null;
      }
      off.liveAfter = performance.now() + livePause(reply.ms || 0);
      const next = off.queued;
      if (next && next.key !== off.key && next.live && performance.now() < off.liveAfter) {
        // the newest live update waits for the pause; the result that came is drawn meanwhile
        this.startQueuedLater(off);
        this.calculated?.(live);
        return;
      }
      off.queued = null;
      if (next && next.key !== off.key) this.runOffThread(next.job, next.key, next.series, next.live);
      else this.calculated?.(live && !next);
    });
  }

  /** The queued job starts at the end of the live pause (a newer one queued meanwhile replaces it). */
  private startQueuedLater(off: OffThreadRun): void {
    if (off.liveTimer) return;
    off.liveTimer = setTimeout(() => {
      off.liveTimer = null;
      if (this.off !== off || off.running) return;
      const next = off.queued;
      off.queued = null;
      if (next && next.key !== off.key) this.runOffThread(next.job, next.key, next.series, next.live);
    }, Math.max(0, off.liveAfter - performance.now()));
  }

  /** The study's result for these bars and inputs, its palette plots in the colours of `styles`; null when it has
   *  none (it failed or it waits for data: `error`, `loading`). `live`: a live update asks. */
  calculate(entry: IndicatorRegistryEntry, bars: Bar[], inputs: Record<string, unknown>, styles: IndicatorStyleOverrides, live = false): any {
    this.error = null;
    this.loading = false;
    this.calcRaw = null;
    try {
      // A Script Lab chart's pinned test data sets the clock (its end).
      const ctx: StudyCalcContext = { ...this.scriptChart, ...this.chartState(), now: this.scriptChart?.now ?? serverNow(), chartId: this.chartId, studyId: this.studyId };
      const store = this.otherSymbols;
      const used = new Set<string>();
      this.usedSymbols = used;
      if (store) {
        const interval = ctx.timeframe ?? '1D';
        ctx.bars = (symbol, timeframe) => {
          used.add(store.key(symbol, timeframe, interval));
          return store.bars(symbol, timeframe, interval);
        };
        ctx.symbolInfo = (symbol) => store.symbolInfo(symbol);
        // Script events (`request.dividends`...) of any symbol, the chart's included.
        ctx.events = (symbol) => {
          used.add(store.eventsKey(symbol));
          return store.scriptEvents(symbol);
        };
        const ticker = ctx.tickerid;
        if (ticker) {
          const session = ctx.sessionType === 'extended' ? 'ETH' : 'RTH';
          ctx.lowerBars = (resolution, from) => {
            used.add(store.lowerKey(ticker, resolution, session));
            return store.lowerBars(ticker, resolution, session, from);
          };
          ctx.chartEvents = () => {
            used.add(store.eventsKey(ticker));
            return store.events(ticker);
          };
        }
        ctx.fundamentals = (symbol) => {
          const sym = symbol.trim() || ticker;
          if (!sym) return null;
          used.add(store.fundamentalsKey(sym));
          return store.fundamentals(sym);
        };
      }
      // Daily and longer bars at the session open, as studies read them (strategies restamp their own bars: the
      // broker and the report keep the chart's bar times).
      // A worker calculation restamps them in the worker (and puts the result back on the chart's times there).
      const offThread = this.calculatesOffThread(entry);
      const restamp = (list: Bar[]) => (isStrategyId(entry.id) ? list : scriptBars(list, ctx));
      // The workers restamp the library studies' and the user scripts' bars (and put their results back) themselves.
      const workerBars = offThread || isUserIndicatorId(entry.id);
      const seen = workerBars ? bars : restamp(bars);
      // Only for a study that reads it: another one would calculate every bar again (a strategy, its whole backtest)
      // after each scroll.
      const range = entry.usesVisibleRange ? this.visibleRange() : null;
      if (range) {
        const left = barIndexAt(bars, range.from, true);
        const right = barIndexAt(bars, range.to, false);
        if (left >= 0 && right >= left) {
          const [l, r] = workerBars ? restamp([bars[left], bars[right]]) : [seen[left], seen[right]];
          ctx.leftVisibleBarTime = (l.time as unknown as number) * 1000;
          ctx.rightVisibleBarTime = (r.time as unknown as number) * 1000;
        }
      }
      // Source inputs naming another source of the chart read its values (the bars keep their index).
      const values = this.sourceValues;
      setSourceResolver(values ? (name) => values(name, bars) : null);
      if (this.sourceVersions) ctx.sourceVersion = this.sourceVersions;
      let result: unknown;
      try {
        if (offThread) {
          const off = this.offThreadResult(entry, bars, inputs, ctx, live);
          if (off.error) {
            this.error = off.error;
            return null;
          }
          result = off.result;
        } else {
          result = (entry.calculate as (b: Bar[], i: Record<string, unknown>, ctx: StudyCalcContext) => unknown)(seen, inputs, ctx);
        }
      } finally {
        setSourceResolver(null);
      }
      this.calcRaw = result;
      if ((result as { pending?: boolean } | null)?.pending) this.loading = true;
      // Another symbol it reads cannot be loaded: the study fails and draws nothing.
      if (store && [...used].some((k) => store.failed(k))) {
        this.error = INVALID_SYMBOL;
        return null;
      }
      if (seen !== bars && result && typeof result === 'object' && !restored.has(result)) {
        restoreTimes(result, seen, bars);
        restored.add(result);
      }
      // A result calculated here is held packed too (a worker's is packed when it comes).
      if (!offThread) result = packPlots(result);
      return withPaletteColors(entry, result, styles);
    } catch (err) {
      // Bars of other symbols still loading: the chart calculates the study again when they arrive.
      if (err instanceof MissingSymbolDataError) {
        this.loading = true;
        return null;
      }
      // A single indicator throwing must not break the chart or its siblings; the legend shows the error.
      this.error = studyErrorOf(err);
      // eslint-disable-next-line no-console
      console.warn(`[indicators] ${entry.id} failed to calculate`, err);
      return null;
    }
  }
}
