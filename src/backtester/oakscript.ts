/**
 * OakScript strategies on the OpenTrader broker.
 *
 * `runOakScriptStrategy` runs a script body and returns the same `BacktestReport` as `runBacktest`; `createStrategyRun`
 * does it on each live update, calculating the newest bars only. The script API's calls reach the broker through
 * `BrokerEngine` (broker-engine.ts), the other symbols a script reads come from script-symbols.ts and the bar times it
 * sees from script-times.ts.
 */
import {
  createScriptRun,
  executeIntrabar,
  executeScript,
  StrategyRecorder,
  type ChartContext,
  type ScriptOptions,
  type ScriptRun,
  type ScriptRunResult,
  type StrategyProperties as ScriptStrategyProperties,
} from 'oakscriptjs/script';
import { BrokerEngine, brokerProperties } from './broker-engine';
import { backtestReport, binIntrabars, heikinAshiBars } from './run';
import { chartWithSymbols, DECLARATION_CHART, type OtherSymbolData } from './script-symbols';
import { restoreTimes, scriptBars, withChartTimes } from './script-times';
import { seedSymbol } from '../data/symbol-name';
import {
  DEFAULT_SYMBOL,
  keepsOrderLog,
  type BacktestReport,
  type Bar,
  type StrategyProperties,
  type SymbolInfo,
} from './types';

// The rest of the app reads the engine, the other symbols' data and the script times through this module.
export { BrokerEngine, brokerProperties, chartWithSymbols, DECLARATION_CHART, restoreTimes, scriptBars, withChartTimes, type OtherSymbolData };

/** A built-in strategy written as an OakScript script (src/backtester/scripts/). Its title, inputs and
 *  strategy() properties are the ones the script declares. */
export interface ScriptStrategy {
  /** Stable id, e.g. "ut-bot-v2". */
  key: string;
  /** Pine source this script follows (the reference app script id). */
  source: { id: string; name: string; author: string };
  /** The script body (oakscriptjs/script API). */
  body: () => void;
}

export interface OakScriptRunOptions {
  inputs?: Record<string, unknown>;
  /** Overrides of the script's strategy() properties (Strategy Tester / Properties tab). */
  properties?: Partial<StrategyProperties>;
  symbol?: Partial<SymbolInfo>;
  /** Chart context of the script (timeframe, session...); the symbol fields come from `symbol`. */
  chart?: ChartContext;
  /** Lower-timeframe bars (time ascending) for the bar magnifier (`barMagnifier` property). */
  intrabars?: Bar[];
  /** Period of the lower-timeframe bars, seconds (default: inferred from their times). */
  intrabarSeconds?: number;
  /** The chart shows Heikin Ashi bars of `bars` (see RunOptions.heikinAshi of run.ts). */
  heikinAshi?: boolean;
  /** Bars and properties of other symbols the script reads (`request.security` of another ticker). */
  symbols?: OtherSymbolData;
}

/**
 * What a run gives the chart to draw: its result, with the kinds of drawings it created (the Style tab lists one row
 * per kind) and the colour of each plot on this chart (`plotColors`). A plot's colour can depend on the symbol
 * (`syminfo.tickerid.endsWith("PE") ? a : b`, #454): the compile step declares the plots on a stand-in symbol, so the
 * chart draws the colour of its own run.
 */
export function drawnResult(run: Pick<ScriptRunResult, 'result' | 'drawingKinds' | 'plotConfig'>): ScriptRunResult['result'] {
  const plotColors: Record<string, string> = {};
  for (const p of run.plotConfig) if (typeof p.color === 'string') plotColors[p.id] = p.color;
  const colored = Object.keys(plotColors).length > 0;
  if (!colored && !run.drawingKinds.length) return run.result;
  return {
    ...run.result,
    ...(run.drawingKinds.length ? { drawingKinds: run.drawingKinds } : {}),
    ...(colored ? { plotColors } : {}),
  };
}

export interface OakScriptRunResult {
  /** undefined when the script did not declare strategy() or did not run strategy.eachBar(). */
  report?: BacktestReport;
  /** Everything the script declared: inputs, plots, strategy properties. */
  script: ScriptRunResult;
}

/** The symbol fields a chart context carries (`timezone`, `mintick`). */
export function symbolOf(chart: ChartContext | undefined): Partial<SymbolInfo> {
  const out: Partial<SymbolInfo> = {};
  if (chart?.timezone) out.timezone = chart.timezone;
  if (chart?.mintick) out.mintick = chart.mintick;
  if (chart?.pointvalue) out.pointValue = chart.pointvalue;
  return out;
}

/** The bars of one calculation of a strategy, read by its engine factory (a live run keeps one factory for all its
 *  updates). */
interface StrategyPass {
  /** The chart bars, the bars the strategy runs on (Heikin Ashi or the chart bars) and the bars the script sees. */
  bars: Bar[];
  ha: Bar[];
  seen: Bar[];
  /** The bars the broker fills on. */
  fills: Bar[];
  /** The chart context of the intrabar runs. */
  chart: ChartContext;
  engine?: BrokerEngine;
}

/** The charted symbol of a run: the chart context carries its exchange zone and tick. */
function strategySymbol(opts: OakScriptRunOptions): SymbolInfo {
  return { ...DEFAULT_SYMBOL, ...symbolOf(opts.chart), ...opts.symbol };
}

/** The chart context of a strategy script: the chart's (with the accessors of other symbols' bars) and the symbol's. */
function strategyChart(chart: ChartContext, symbol: SymbolInfo): ChartContext {
  return { timezone: symbol.timezone, ...chart, mintick: symbol.mintick, pointvalue: symbol.pointValue, mincontract: symbol.qtyStep };
}

/** The strategy() properties a script declares: a run on zero bars (undefined when it declares none). */
function declaredProperties(body: () => void, opts: OakScriptRunOptions, chart: ChartContext, symbol: SymbolInfo): ScriptStrategyProperties | undefined {
  return executeScript(body, [], opts.inputs ?? {}, chart, {
    strategyEngine: ({ properties }) => new BrokerEngine([], brokerProperties(properties), symbol),
  }).strategyConfig;
}

/** The script options of a strategy on the broker: its engine on the bars of the current pass. With a recorder, the
 *  script runs again inside the bars when its properties ask for it. */
function strategyOptions(body: () => void, opts: OakScriptRunOptions, symbol: SymbolInfo, pass: StrategyPass, recorder?: StrategyRecorder): ScriptOptions {
  return {
    strategyEngine: ({ properties }) => {
      const props = { ...brokerProperties(properties), ...opts.properties };
      pass.fills = opts.heikinAshi && !props.fillOrdersOnStandardOhlc ? pass.ha : pass.bars;
      const magnify = props.barMagnifier && !opts.heikinAshi;
      const e = (pass.engine = new BrokerEngine(pass.fills, props, symbol, magnify ? binIntrabars(pass.fills, opts.intrabars, opts.intrabarSeconds) : undefined));
      if (keepsOrderLog(opts.chart)) e.broker.orderLog = [];
      // "On order fill" / "On history bar tick": the script runs again inside the bar, on the bars up to it.
      if (recorder && (props.calcOnOrderFills || props.calcOnEveryHistoryTick)) {
        const { seen, chart } = pass;
        // One array for all the ticks (a copy per tick was most of the time on long histories): the main run's bars up
        // to the tick's bar, then the bar as it stands at the tick, which the next tick puts back.
        const upTo: Bar[] = [];
        e.broker.onIntrabar = (i, tick) => {
          if (upTo.length) upTo[upTo.length - 1] = seen[upTo.length - 1];
          if (upTo.length > i) upTo.length = i;
          while (upTo.length < i) upTo.push(seen[upTo.length]);
          upTo.push({ ...seen[i], high: tick.high, low: tick.low, close: tick.close, volume: tick.volume });
          executeIntrabar(body, upTo, opts.inputs ?? {}, chart, { bar: i, lastBarIndex: seen.length - 1, engine: e, recorder });
        };
      }
      return e;
    },
    recorder,
  };
}

/**
 * Sets `pass` to the bars of a calculation; returns the chart context of the script run. `skipLast`: a realtime last
 * bar still open, which the script does not run on without calc_on_every_tick ("On realtime bar tick"); the broker
 * still fills the pending orders on it (see strategyResult). A realtime bar that closed (`lastBarConfirmed`) runs.
 */
function setPass(pass: StrategyPass, bars: Bar[], opts: OakScriptRunOptions, chart: ChartContext, skipLast: boolean): ChartContext {
  pass.bars = bars;
  pass.ha = opts.heikinAshi ? heikinAshiBars(bars) : bars;
  pass.fills = bars;
  const seen = scriptBars(pass.ha, opts.chart);
  pass.seen = skipLast ? seen.slice(0, -1) : seen;
  pass.chart = chart;
  pass.engine = undefined;
  return skipLast ? { ...chart, realtime: false, lastBarConfirmed: true } : chart;
}

/** The report of a calculation, and the script's output on the chart's bar times. `copyTimes`: the output is a live
 *  run's (see withChartTimes). */
function strategyResult(pass: StrategyPass, script: ScriptRunResult, skipLast: boolean, t0: number, copyTimes: boolean): OakScriptRunResult {
  const engine = pass.engine;
  if (skipLast && engine && pass.seen.length) {
    const last = pass.bars.length - 1;
    engine.processBar(last);
    engine.equity[last] = engine.broker.equity;
  }
  if (pass.seen !== pass.ha) {
    if (copyTimes) script = { ...script, result: withChartTimes(script.result, pass.seen, pass.bars) };
    else restoreTimes(script.result, pass.seen, pass.bars);
  }
  const ran = engine !== undefined && !engine.equity.some(Number.isNaN);
  return { script, report: ran ? backtestReport(pass.fills, engine!.broker, engine!.equity, t0) : undefined };
}

/** Runs an OakScript strategy (a script body using oakscriptjs/script) on the OpenTrader broker. */
export function runOakScriptStrategy(body: () => void, bars: Bar[], opts: OakScriptRunOptions = {}): OakScriptRunResult {
  const t0 = performance.now();
  const symbol = strategySymbol(opts);
  const chart = strategyChart(chartWithSymbols(opts.chart, opts.symbols), symbol);
  // The declared "On realtime bar tick" is read from a zero-bar run.
  const realtime = chart.realtime === true && chart.lastBarConfirmed !== true && bars.length > 0;
  const everyTick = opts.properties?.calcOnEveryTick ?? (realtime ? (declaredProperties(body, opts, chart, symbol)?.calc_on_every_tick ?? false) : true);
  const skipLast = realtime && !everyTick;
  const pass = {} as StrategyPass;
  const runChart = setPass(pass, bars, opts, chart, skipLast);
  const recorder = new StrategyRecorder();
  const script = executeScript(body, pass.seen, opts.inputs ?? {}, runChart, strategyOptions(body, opts, symbol, pass, recorder));
  return strategyResult(pass, script, skipLast, t0, false);
}

/** A run of runOakScriptStrategy on each update of the chart bars (see createStrategyRun). */
export interface OakScriptStrategyRun {
  /** The strategy on `bars`, with why it calculated every bar (null: the newest bars only). */
  update(bars: Bar[], opts?: OakScriptRunOptions): OakScriptRunResult & { fullRunReason: string | null };
}

/** The run of one set of inputs, properties, symbol and lower-timeframe bars. */
type LiveStrategy = {
  fixed: string;
  intrabars: Bar[] | undefined;
  /** null: every update is a full run (`reason`). */
  run: ScriptRun | null;
  reason: string | null;
  everyTick: boolean;
  pass: StrategyPass;
  /** Bars of other symbols of the last update, read through accessors that stay the same (a new accessor is another
   *  chart context: a full run). */
  symbols: OtherSymbolData | undefined;
  barsOf: NonNullable<ChartContext['bars']>;
  infoOf: NonNullable<ChartContext['symbolInfo']>;
  eventsOf: NonNullable<ChartContext['events']>;
};

/**
 * A strategy that calculates only the newest bars on a live update (oakscriptjs createScriptRun): the broker state at
 * the last confirmed bar is put back (BrokerEngine.save / restore) and the bars from the forming bar are calculated
 * again; the report, the trades and the drawn outputs are those of runOakScriptStrategy on the same bars. Other inputs,
 * properties, symbol, Heikin Ashi or lower-timeframe bars start a new run. A strategy that runs inside the bars (on
 * order fills, on history ticks) calculates every bar. `verify`: see ScriptRunOptions.
 */
export function createStrategyRun(body: () => void, options: { verify?: number } = {}): OakScriptStrategyRun {
  let current: LiveStrategy | null = null;
  const start = (opts: OakScriptRunOptions, symbol: SymbolInfo, fixed: string): LiveStrategy => {
    const live: LiveStrategy = {
      fixed,
      intrabars: opts.intrabars,
      run: null,
      reason: null,
      everyTick: false,
      pass: {} as StrategyPass,
      symbols: opts.symbols,
      barsOf: (s, tf) => live.symbols?.bars[`${s}|${tf}`],
      infoOf: (s) => live.symbols?.info[s],
      eventsOf: (s) => live.symbols?.events?.[s],
    };
    const declared = declaredProperties(body, opts, strategyChart(chartWithSymbols(opts.chart, opts.symbols), symbol), symbol);
    if (!declared) {
      live.reason = 'the script does not declare strategy()';
      return live;
    }
    const props = { ...brokerProperties(declared), ...opts.properties };
    live.everyTick = props.calcOnEveryTick;
    if (props.calcOnOrderFills || props.calcOnEveryHistoryTick) {
      live.reason = 'the strategy calculates again inside the bars (on order fills or on history ticks)';
      return live;
    }
    live.run = createScriptRun(body, opts.inputs ?? {}, {}, { ...strategyOptions(body, opts, symbol, live.pass), verify: options.verify });
    return live;
  };
  return {
    update(bars, opts = {}) {
      const t0 = performance.now();
      const symbol = strategySymbol(opts);
      const fixed = JSON.stringify([opts.inputs ?? {}, opts.properties ?? {}, symbol, opts.heikinAshi === true, opts.intrabarSeconds ?? null]);
      if (!current || current.fixed !== fixed || current.intrabars !== opts.intrabars) current = start(opts, symbol, fixed);
      const live = current;
      if (!live.run) return { ...runOakScriptStrategy(body, bars, opts), fullRunReason: live.reason };
      live.symbols = opts.symbols;
      const chart = strategyChart(opts.symbols ? { ...opts.chart, bars: live.barsOf, symbolInfo: live.infoOf, events: live.eventsOf, seedSymbol } : { ...opts.chart, seedSymbol }, symbol);
      const skipLast = chart.realtime === true && chart.lastBarConfirmed !== true && bars.length > 0 && !live.everyTick;
      const runChart = setPass(live.pass, bars, opts, chart, skipLast);
      const script = live.run.update(live.pass.seen, runChart);
      return { ...strategyResult(live.pass, script, skipLast, t0, true), fullRunReason: live.run.fullRunReason };
    },
  };
}
