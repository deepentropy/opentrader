/*
 * strategy-entries — the backtester's strategy ports as registry entries with
 * id `strategy:<key>`. registry.ts routes those ids here, so a strategy is
 * added, persisted, listed in the legend and recomputed (load, history
 * paging, live bars) by the same pipeline as any indicator.
 *
 * Built-in OakScript strategies (backtester/scripts: community scripts listed
 * with the ports; backtester/builtins: the reference app's built-in
 * strategies, listed under Technicals) have the id `strategy:<key>` and run in
 * the backtest worker too; their title, inputs and properties come from a run
 * of the script on zero bars.
 *
 * OakScript strategies (editor panel scripts that declare strategy()) use the
 * same pipeline with key `user:<scriptId>` (id `strategy:user:<scriptId>`):
 * they run in the OakScript worker through the backtester's oakscriptjs
 * adapter (backtester/oakscript.ts) instead of the backtest worker.
 *
 * `calculate(bars, inputs, { chartId })` is synchronous; the backtest runs in
 * a worker. Same stale-while-revalidate scheme as user-scripts.ts, but the
 * cache is per chart AND strategy (a report belongs to one chart's bars):
 * calculate() returns the last result and schedules a run when the bars or
 * inputs moved (a live update after the pause of the run before, live-pace.ts); the worker's answer is published to the Strategy Tester store
 * and STRATEGY_UPDATED_EVENT makes that chart re-render.
 */
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import type { ChartContext, LogEntry, StrategyProperties as ScriptStrategyProperties } from "oakscriptjs/script";
import { BacktestFailed, getBacktestClient, type BacktestClient } from "../../../backtester/client";
import type { StudyCalcContext } from "./indicator-layer";
import { brokerProperties, DECLARATION_CHART, runOakScriptStrategy, type OtherSymbolData, type ScriptStrategy } from "../../../backtester/oakscript";
import { SCRIPT_STRATEGIES } from "../../../backtester/scripts";
import { BUILTIN_STRATEGIES } from "../../../backtester/builtins";
import { STRATEGIES } from "../../../backtester/strategies";
import { DEFAULT_PROPERTIES, type Bar, type StrategyProperties } from "../../../backtester/types";
import type { BacktestError, BacktestOutput } from "../../../backtester/worker-types";
import * as scripts from "../../../data/oakscript-store";
import { strategyTester } from "../../../data/strategy-tester-store";
import { getOakEngine, OakEngineError, type OakEngine } from "../../oakscript/engine";
import { typeIdOf } from "../../../data/studies/study-id";
import { addRequests, chartContextKey, enterScope, noRequests, readRequests, seriesOf, type SymbolRequests } from "./symbol-requests";
import { emitAppEvent, type AppEvents } from "../../../data/app-events";
import type { OakCompiledMeta } from "../../oakscript/engine-types";
import { onPluginScriptsChanged } from "../../../data/plugin-scripts";
import { barsSignature, resultChanged } from "./study-signatures";
import { isLiveUpdate, LivePacer, type LiveShape } from "./live-pace";

export const STRATEGY_PREFIX = "strategy:";
/** Study input key holding the strategy() property overrides (initial capital...). */
export const PROPERTIES_INPUT = "__properties";
/** Study input key holding the Settings > Style options (trade marks only, no rerun). */
export const STYLE_INPUT = "__style";
export type StrategyStyle = { tradesOnChart: boolean; signalLabels: boolean; quantity: boolean };
export const DEFAULT_STRATEGY_STYLE: StrategyStyle = { tradesOnChart: true, signalLabels: true, quantity: true };
export function strategyStyleOf(inputs: Record<string, unknown> | null | undefined): StrategyStyle {
  return { ...DEFAULT_STRATEGY_STYLE, ...((inputs?.[STYLE_INPUT] as Partial<StrategyStyle> | undefined) ?? {}) };
}
export const STRATEGY_UPDATED_EVENT = "strategy-report-updated" as const;
export type StrategyUpdatedDetail = AppEvents[typeof STRATEGY_UPDATED_EVENT];

export const isStrategyId = (id: string): boolean => id.startsWith(STRATEGY_PREFIX);
export const strategyId = (key: string): string => STRATEGY_PREFIX + key;
/** Run key of a strategy study: its key plus the instance suffix ("ma-cross#2"),
 *  so each instance has its own backtest and report. */
export const strategyKeyOf = (id: string): string => id.slice(STRATEGY_PREFIX.length);
/** Definition key of a strategy study (instance suffix dropped). */
export const strategyDefKeyOf = (id: string): string => strategyKeyOf(typeIdOf(id));

/** OakScript strategies: key `user:<scriptId>`, id `strategy:user:<scriptId>`. */
const USER_KEY_PREFIX = "user:";
export const userStrategyId = (scriptId: string): string => strategyId(USER_KEY_PREFIX + scriptId);
const userScriptIdOf = (key: string): string | null => (key.startsWith(USER_KEY_PREFIX) ? key.slice(USER_KEY_PREFIX.length) : null);

const EMPTY_RESULT = { metadata: { title: "", overlay: true }, plots: {} };
/** What calculate() returns while the study waits for its first result (worker run, other symbols' bars): the chart
 *  shows the study as loading. */
const PENDING_RESULT = { ...EMPTY_RESULT, pending: true };

/** A backtest to run: its bars (a snapshot), inputs and chart. */
type Job = { bars: Bar[]; inputs: Record<string, unknown>; chart: ChartContext | undefined; heikinAshi: boolean; symbols: OtherSymbolData | undefined; key: string; live: boolean };

type Runtime = {
  /** Key of the last run started. */
  key: string | null;
  /** Runs one backtest at a time, live updates after their pause. */
  pacer: LivePacer<Job>;
  /** What the last run asked for was asked on (null: the next one is not a live update). */
  shape: LiveShape | null;
  /** Drawing output of the last finished run (OakScript strategies), what calculate() returns. */
  visuals: unknown;
  /** The series `visuals` was calculated on (seriesOf): on another one it is not drawn. */
  visualsSeries: string | null;
  /** Bars of other symbols the script asked for (`request.security`): given with every run. */
  requests: SymbolRequests;
  /** Why the last run calculated every bar instead of the newest ones (null: it did not, or not known). */
  fullRunReason: string | null;
  /** Its study or chart went while it ran: dropped once it ends, unless the study is calculated again first
   *  (releaseStrategyRuns). */
  released: boolean;
};

const runtimes = new Map<string, Runtime>();
const entries = new Map<string, IndicatorRegistryEntry>();

/** Runs one backtest: resolves with the report, or null when a newer run superseded it. `heikinAshi`: the chart
 *  shows Heikin Ashi bars of `bars`. */
type Execute = (
  channel: string,
  bars: Bar[],
  inputs: Record<string, unknown>,
  properties: Partial<StrategyProperties>,
  chart: ChartContext | undefined,
  heikinAshi: boolean,
  symbols: OtherSymbolData | undefined,
) => Promise<BacktestOutput | null>;

async function run(strategyKey: string, execute: Execute, chartId: string, rt: Runtime, job: Job): Promise<void> {
  const { bars, inputs: allInputs, chart, heikinAshi, symbols, key } = job;
  const { [PROPERTIES_INPUT]: properties, ...inputs } = allInputs;
  rt.key = key;
  const startedAt = performance.now();
  const requests = rt.requests.list;
  const prev = strategyTester.run(chartId, strategyKey);
  strategyTester.setRun(chartId, strategyKey, { status: "running", report: prev?.report ?? null, error: null, bars: bars.length });
  try {
    const out = await execute(`${chartId}|${strategyKey}`, bars, inputs, (properties ?? {}) as Partial<StrategyProperties>, chart, heikinAshi, symbols);
    if (out && !rt.released) {
      rt.visuals = out.visuals ?? null;
      // The changes may have come in place: a study reading this one sees another version.
      resultChanged(rt.visuals);
      rt.visualsSeries = seriesOf(chart);
      rt.fullRunReason = out.fullRunReason ?? null;
      strategyTester.setRun(chartId, strategyKey, { status: "done", report: out.report, error: null, bars: bars.length });
    }
  } catch (err) {
    const error: BacktestError =
      err instanceof BacktestFailed || err instanceof OakEngineError ? err.detail : { message: String(err) };
    if (error.missing?.length) {
      // The script reads other symbols: the chart loads them and the run starts again with them (the run stays
      // "running" meanwhile).
      addRequests(requests, error.missing);
      rt.key = null;
      rt.shape = null;
      return;
    }
    rt.visuals = null;
    if (!rt.released) strategyTester.setRun(chartId, strategyKey, { status: "error", report: null, error, bars: bars.length });
  } finally {
    if (rt.released) runtimes.delete(`${chartId}|${strategyKey}`);
    // The result drawn meanwhile when the next run waits (or nothing waits).
    if (!rt.pacer.done(performance.now() - startedAt)) emitAppEvent(STRATEGY_UPDATED_EVENT, { chartId, key: strategyKey });
  }
}

function makeCalculate(
  strategyKey: string,
  defaultInputs: () => Record<string, unknown>,
  execute: Execute,
): IndicatorRegistryEntry["calculate"] {
  return ((bars: Bar[], inputs?: Record<string, unknown>, ctx?: StudyCalcContext) => {
    // The chart context without the app's own fields. A forming newest bar is a realtime bar (`realtime`):
    // the strategy runs on it only with "On realtime bar tick".
    // The accessors of other symbols stay out: functions do not cross to the worker (the lower-timeframe bars and
    // chart events accessors of the profile studies neither).
    const { chartId = "", studyId, heikinAshi: ha, bars: symbolBars, symbolInfo, events: symbolEvents, ...withFns } = (ctx ?? {}) as Partial<StudyCalcContext>;
    const chart = Object.fromEntries(Object.entries(withFns).filter(([, v]) => typeof v !== "function")) as typeof withFns;
    const heikinAshi = ha === true;
    // One backtest per study instance: two instances of a strategy on a chart
    // run (and report) separately.
    const runKey = studyId ? strategyKeyOf(studyId) : strategyKey;
    // Strategy properties (Strategy Tester pills / Properties) ride in the
    // study inputs under PROPERTIES_INPUT, so they persist with the pane.
    const { [PROPERTIES_INPUT]: props, [STYLE_INPUT]: _style, ...rest } = (inputs ?? {}) as Record<string, unknown>;
    const typedInputs = { ...defaultInputs(), ...rest, [PROPERTIES_INPUT]: props ?? {} };
    const rtKey = `${chartId}|${runKey}`;
    let rt = runtimes.get(rtKey);
    if (!rt) {
      const made: Runtime = { key: null, pacer: null as never, shape: null, visuals: null, visualsSeries: null, requests: noRequests(), fullRunReason: null, released: false };
      made.pacer = new LivePacer<Job>((job) => void run(runKey, execute, chartId, made, job), () => made.key);
      runtimes.set(rtKey, (rt = made));
    }
    rt.released = false;
    // Bars of the other symbols the script reads: read on every calculation (the chart loads them and keeps them
    // while a study reads them); one not loaded yet holds the run until it arrives.
    const inputsKey = JSON.stringify(typedInputs);
    enterScope(rt.requests, `${seriesOf(chart)}|${inputsKey}`);
    const read = readRequests(rt.requests.list, symbolBars, symbolInfo, symbolEvents);
    const kept = rt.visualsSeries === seriesOf(chart) ? rt.visuals : null;
    if (!read) return kept ?? PENDING_RESULT;
    const { symbols, key: symbolsKey } = read;
    const contextKey = `${chartContextKey(chart)}:${heikinAshi}`;
    const key = `${barsSignature(bars)}|${inputsKey}|${contextKey}${symbolsKey}`;
    if (bars.length && rt.key !== key && rt.pacer.queued?.key !== key) {
      const shape: LiveShape = { context: `${contextKey}|${inputsKey}`, n: bars.length, first: bars[0]?.time };
      const live = isLiveUpdate(rt.shape, shape);
      rt.shape = shape;
      // Snapshot: ChartView mutates its bar array in place on live ticks.
      const snapshot = bars.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume }));
      rt.pacer.request({ bars: snapshot, inputs: typedInputs, chart, heikinAshi, symbols, key, live });
    }
    // The last run for these bars and inputs stopped on an error: the chart shows it with the study.
    const last = strategyTester.run(chartId, runKey);
    const running = rt.pacer.running;
    if (!running && rt.key === key && last?.status === "error" && last.error) throw new Error(last.error.message);
    return kept ?? (running || rt.key !== key ? PENDING_RESULT : EMPTY_RESULT);
  }) as IndicatorRegistryEntry["calculate"];
}

// ── OakScript strategies (editor panel scripts) ──────────────────────────────

/** Engine generation each user strategy script was compiled in (the engine compiles it again on each of its workers
 *  itself). */
const compiledGen = new Map<string, number>();

function applyUserMeta(entry: IndicatorRegistryEntry, name: string, meta: OakCompiledMeta | undefined): void {
  const e = entry as unknown as Record<string, unknown>;
  e.name = name;
  e.shortName = meta?.shortTitle ?? name;
  const overlay = meta?.overlay ?? true;
  e.overlay = overlay;
  e.metadata = { title: meta?.title ?? name, shortTitle: meta?.shortTitle ?? name, overlay, ...(meta?.scale ? { scale: meta.scale } : {}), ...(meta?.scaleMargins ? { scaleMargins: meta.scaleMargins } : {}) };
  e.inputConfig = meta?.inputConfig ?? [];
  e.defaultInputs = meta?.defaultInputs ?? {};
  // The script calls alert(): its alert conditions add the calls to the order fills.
  e.hasAlertFunction = meta?.hasAlertFunction;
  e.usesVisibleRange = meta?.usesVisibleRange;
  applyDrawingConfigs(e, meta ?? {});
}

/** The plot / hline / fill / shape / bar color / arrow declarations a script's drawing output needs. */
function applyDrawingConfigs(e: Record<string, unknown>, c: DrawingConfigs): void {
  e.plotConfig = c.plotConfig ?? [];
  e.hlineConfig = c.hlineConfig?.length ? c.hlineConfig : undefined;
  e.fillConfig = c.fillConfig?.length ? c.fillConfig : undefined;
  e.shapeConfig = c.shapeConfig?.length ? c.shapeConfig : undefined;
  e.barColorConfig = c.barColorConfig?.length ? c.barColorConfig : undefined;
  e.arrowConfig = c.arrowConfig?.length ? c.arrowConfig : undefined;
  e.plotCandleConfig = c.candleConfig?.length ? c.candleConfig : undefined;
  e.drawingKinds = c.drawingKinds?.length ? c.drawingKinds : undefined;
  // The outputs in declaration order (the Style tab lists them so).
  e.outputs = c.outputs?.length ? c.outputs : undefined;
}

type DrawingConfigs = {
  plotConfig?: unknown[];
  hlineConfig?: unknown[];
  fillConfig?: unknown[];
  shapeConfig?: unknown[];
  barColorConfig?: unknown[];
  arrowConfig?: unknown[];
  candleConfig?: unknown[];
  drawingKinds?: string[];
  outputs?: unknown[];
};

function userExecute(scriptId: string, entry: IndicatorRegistryEntry): Execute {
  return async (channel, bars, inputs, properties, chart, heikinAshi, symbols) => {
    const engine = getOakEngine();
    if (compiledGen.get(scriptId) !== engine.generation) {
      const script = scripts.loadScript(scriptId);
      if (!script) throw new OakEngineError({ message: "Script no longer exists." });
      const meta = await engine.compile(scriptId, script.source);
      compiledGen.set(scriptId, engine.generation);
      scripts.saveCompiledMeta(scriptId, meta);
      applyUserMeta(entry, script.name, meta);
    }
    // The worker keeps the run of each chart's strategy (the channel): a live update sends the changed bars.
    const out = await engine.backtest(scriptId, bars, inputs, properties, chart, heikinAshi, magnifies(USER_KEY_PREFIX + scriptId, properties), symbols, channel);
    noteDrawingKinds(entry, out?.visuals);
    return out;
  };
}

/** The kinds of drawings a run created join the entry's (the Style tab lists one row per kind). */
function noteDrawingKinds(entry: IndicatorRegistryEntry, visuals: unknown): void {
  const kinds = (visuals as { drawingKinds?: string[] } | null)?.drawingKinds;
  if (!kinds?.length) return;
  const e = entry as unknown as { drawingKinds?: string[] };
  e.drawingKinds = [...new Set([...(e.drawingKinds ?? []), ...kinds])];
}

function userStrategyEntry(id: string, scriptId: string): IndicatorRegistryEntry | undefined {
  const script = scripts.loadScript(scriptId);
  if (!script) return undefined;
  const entry = { id, group: "community", category: "Trend", overlay: true, plotConfig: [] } as unknown as IndicatorRegistryEntry;
  applyUserMeta(entry, script.name, script.meta);
  (entry as unknown as Record<string, unknown>).calculate = makeCalculate(
    USER_KEY_PREFIX + scriptId,
    () => (entry.defaultInputs ?? {}) as Record<string, unknown>,
    userExecute(scriptId, entry),
  );
  return entry;
}

/** Editor-side hook: the panel compiled `scriptId`. Refreshes its strategy
 *  entry (name, inputs) and reruns its backtest on every chart holding it. */
export function notifyUserStrategyCompiled(scriptId: string, meta: OakCompiledMeta): void {
  compiledGen.set(scriptId, getOakEngine().generation);
  const entry = entries.get(userStrategyId(scriptId));
  if (!entry) return;
  applyUserMeta(entry, scripts.loadScript(scriptId)?.name ?? meta.title, meta);
  const key = USER_KEY_PREFIX + scriptId;
  for (const [rtKey, rt] of runtimes) {
    // `${chartId}|${runKey}`, the run key carrying the instance suffix.
    const bar = rtKey.indexOf("|");
    const runKey = rtKey.slice(bar + 1);
    if (typeIdOf(runKey) !== key) continue;
    rt.key = null; // rerun on the next render, at once (not after a live pause)
    rt.shape = null;
    rt.pacer.cancel();
    const chartId = rtKey.slice(0, bar);
    emitAppEvent(STRATEGY_UPDATED_EVENT, { chartId, key: runKey });
  }
}

/** Why a user strategy recalculates every bar on the live updates of a chart showing it (null: it does not, or it is
 *  on no chart): the script editor shows it. */
export function userStrategyFullRunReason(scriptId: string): string | null {
  const key = USER_KEY_PREFIX + scriptId;
  for (const [rtKey, rt] of runtimes) {
    if (rt.fullRunReason !== null && typeIdOf(rtKey.slice(rtKey.indexOf("|") + 1)) === key) return rt.fullRunReason;
  }
  return null;
}

/** The chart `chartId` has only `studies` left (none: it is closed): the runs of its other strategies are dropped, as
 *  releaseUserScriptRuns does. */
export function releaseStrategyRuns(chartId: string, studies: readonly string[] = []): void {
  const kept = new Set(studies.map((id) => `${chartId}|${strategyKeyOf(id)}`));
  for (const [key, rt] of runtimes) {
    if (!key.startsWith(`${chartId}|`) || kept.has(key)) continue;
    rt.pacer.cancel();
    if (!rt.pacer.running) {
      runtimes.delete(key);
      continue;
    }
    Object.assign(rt, { key: null, shape: null, visuals: null, visualsSeries: null, fullRunReason: null, released: true });
  }
}

/** Editor-side hook: a script was deleted. */
export function dropUserStrategy(scriptId: string): void {
  entries.delete(userStrategyId(scriptId));
  compiledGen.delete(scriptId);
}

// A plugin sent another version of its script, or took it back: its strategy entry is built again from the new source.
onPluginScriptsChanged((ids) => {
  for (const id of ids) dropUserStrategy(id);
});

// ── Built-in OakScript strategies ────────────────────────────────────────────

type ScriptDeclaration = {
  title: string;
  shortTitle: string;
  overlay: boolean;
  inputConfig: unknown[];
  defaultInputs: Record<string, unknown>;
  properties: StrategyProperties;
  drawings: DrawingConfigs;
};
const declarations = new Map<string, ScriptDeclaration>();

/** What the script declares (title, inputs, strategy() properties): a run on zero bars, cached. */
function scriptDeclaration(def: ScriptStrategy): ScriptDeclaration {
  let d = declarations.get(def.key);
  if (!d) {
    // Zero bars; a chart context for the scripts whose declarations need one (daily pivot levels).
    const { script } = runOakScriptStrategy(def.body, [], { chart: DECLARATION_CHART });
    const title = script.metadata.title;
    d = {
      title,
      shortTitle: script.metadata.shortTitle ?? title,
      overlay: script.metadata.overlay,
      drawings: script,
      inputConfig: script.inputConfig,
      defaultInputs: script.defaultInputs,
      properties: brokerProperties(script.strategyConfig!),
    };
    declarations.set(def.key, d);
  }
  return d;
}

function scriptStrategyEntry(id: string, def: ScriptStrategy): IndicatorRegistryEntry {
  const d = scriptDeclaration(def);
  const entry = {
    id,
    group: BUILTIN_STRATEGIES.includes(def) ? "standard" : "community",
    category: "Trend",
    name: d.title,
    shortName: d.shortTitle,
    overlay: d.overlay,
    metadata: { title: d.title, shortTitle: d.shortTitle, overlay: d.overlay },
    inputConfig: d.inputConfig,
    defaultInputs: d.defaultInputs,
    calculate: makeCalculate(
      def.key,
      () => d.defaultInputs,
      async (channel, bars, inputs, properties, chart, heikinAshi, symbols) => {
        const out = await getBacktestClient().run(channel, { strategy: def.key, bars, inputs, properties, chart, heikinAshi, symbols }, { magnify: magnifies(def.key, properties), live: true });
        noteDrawingKinds(entry as unknown as IndicatorRegistryEntry, out?.visuals);
        return out;
      },
    ),
  } as Record<string, unknown>;
  applyDrawingConfigs(entry, d.drawings);
  return entry as unknown as IndicatorRegistryEntry;
}

/** Bar magnifier on for a run: the study override, else the strategy's declaration. */
function magnifies(key: string, overrides: Partial<StrategyProperties>): boolean {
  return (overrides.barMagnifier ?? strategyDefaults(strategyId(key))?.barMagnifier) === true;
}

/** The strategy's script has the "On history bar tick" input: not the built-in ports (their reference scripts have
 *  none, the reference app hides the option for them). */
export function hasHistoryTickOption(id: string): boolean {
  if (!isStrategyId(id)) return false;
  const key = strategyDefKeyOf(id);
  return userScriptIdOf(key) !== null || !STRATEGIES.some((d) => d.key === key);
}

/** strategy() properties of a strategy study before overrides: the port's
 *  declaration, or the compiled OakScript declaration (undefined when not
 *  compiled yet or not supported by the broker). */
export function strategyDefaults(id: string): StrategyProperties | undefined {
  if (!isStrategyId(id)) return undefined;
  const key = strategyDefKeyOf(id);
  const scriptId = userScriptIdOf(key);
  if (scriptId !== null) {
    const declared = scripts.loadScript(scriptId)?.meta?.strategy;
    if (!declared) return undefined;
    try {
      return brokerProperties(declared as unknown as ScriptStrategyProperties);
    } catch {
      return undefined;
    }
  }
  const def = STRATEGIES.find((d) => d.key === key);
  if (def) return { ...DEFAULT_PROPERTIES, ...def.properties };
  const script = scriptStrategyOf(key);
  if (!script) return undefined;
  try {
    return scriptDeclaration(script).properties;
  } catch {
    return undefined;
  }
}

/** Resolve `strategy:<key>` (undefined for an unknown key). */
export function getStrategyEntry(studyId: string): IndicatorRegistryEntry | undefined {
  if (!isStrategyId(studyId)) return undefined;
  const id = typeIdOf(studyId);
  const cached = entries.get(id);
  if (cached) return cached;
  const scriptId = userScriptIdOf(strategyKeyOf(id));
  if (scriptId !== null) {
    const user = userStrategyEntry(id, scriptId);
    if (user) entries.set(id, user);
    return user;
  }
  const def = STRATEGIES.find((s) => s.key === strategyKeyOf(id));
  if (!def) {
    const script = scriptStrategyOf(strategyKeyOf(id));
    if (!script) return undefined;
    // A script whose declaration fails is unknown to the callers (dialog rows, favourites, chart), not a crash.
    let entry: IndicatorRegistryEntry;
    try {
      entry = scriptStrategyEntry(id, script);
    } catch (err) {
      console.error(`Strategy ${id} could not be read`, err);
      return undefined;
    }
    entries.set(id, entry);
    return entry;
  }
  const entry = {
    id,
    group: "community",
    category: "Trend",
    name: def.title,
    shortName: def.shortTitle ?? def.title,
    overlay: true,
    metadata: { title: def.title, shortTitle: def.shortTitle ?? def.title, overlay: true },
    // Pine inputs; `time` / group / inline / tooltip ride along for the
    // strategy Inputs tab (IndicatorSettingsDialog).
    inputConfig: def.inputs.map((i) => ({ ...i, defval: (def.defaultInputs as Record<string, unknown>)[i.id] })),
    plotConfig: [],
    defaultInputs: def.defaultInputs as Record<string, unknown>,
    calculate: makeCalculate(
      def.key,
      () => def.defaultInputs as Record<string, unknown>,
      (channel, bars, inputs, properties, chart, heikinAshi) =>
        getBacktestClient().run(channel, { strategy: def.key, bars, inputs, properties, chart, heikinAshi }, { magnify: magnifies(def.key, properties), live: true }),
    ),
  } as unknown as IndicatorRegistryEntry;
  entries.set(id, entry);
  return entry;
}

/** The OakScript strategy of `key`: a community script or a built-in one. */
function scriptStrategyOf(key: string): ScriptStrategy | undefined {
  return SCRIPT_STRATEGIES.find((s) => s.key === key) ?? BUILTIN_STRATEGIES.find((s) => s.key === key);
}

/** The community strategies (ports and OakScript scripts), for the Indicators dialog. */
export function strategyRows(): { id: string; name: string; author: string }[] {
  return [...STRATEGIES, ...SCRIPT_STRATEGIES].map((s) => ({ id: strategyId(s.key), name: s.source.name, author: s.source.author }));
}

/** The reference app's built-in strategies, for Built-In > Technicals > Strategies (by name, as the reference lists
 *  them). */
export function builtinStrategyRows(): { id: string; name: string }[] {
  return BUILTIN_STRATEGIES.map((s) => ({ id: strategyId(s.key), name: s.source.name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The log.*() messages of the last run of a user strategy (#323): of study `studyId` when given, else of its first
 *  study with a result. Null: none has a result. */
export function userStrategyLogs(scriptId: string, studyId?: string): LogEntry[] | null {
  const key = USER_KEY_PREFIX + scriptId;
  for (const [rtKey, rt] of runtimes) {
    const runKey = rtKey.slice(rtKey.indexOf("|") + 1);
    if (typeIdOf(runKey) !== key || (studyId !== undefined && runKey !== strategyKeyOf(studyId))) continue;
    if (rt.visuals) return (rt.visuals as { logs?: LogEntry[] }).logs ?? [];
  }
  return null;
}

// ── Runs off the charts (Script Lab, #445) ───────────────────────────────────

/** The workers a run off the charts uses: Script Lab's batch runs have their own (script-lab/lab-pool.ts). */
export type RunEngines = { oak: OakEngine; backtest: BacktestClient };
/** Engine generation each user script was compiled in, by engine. */
const compiledIn = new WeakMap<OakEngine, Map<string, number>>();
let onceSeq = 0;

/** Compile user script `scriptId` on `oak` unless it is compiled in its worker already. */
export async function compileOn(oak: OakEngine, scriptId: string): Promise<void> {
  let gens = compiledIn.get(oak);
  if (!gens) compiledIn.set(oak, (gens = new Map()));
  if (gens.get(scriptId) === oak.generation) return;
  const script = scripts.loadScript(scriptId);
  if (!script) throw new OakEngineError({ message: "Script no longer exists." });
  await oak.compile(scriptId, script.source);
  gens.set(scriptId, oak.generation);
}

/**
 * One run of strategy study `studyId` on `bars`, off any chart: nothing is kept in its worker or in the Strategy
 * Tester. `inputs`: the study's inputs, its strategy properties included (PROPERTIES_INPUT); the ones not given take
 * their defaults. `chart`: a chart context without accessors (they do not cross to the worker); `symbols`: the bars of
 * the other symbols the script reads. Rejects with BacktestFailed or OakEngineError, whose `detail.missing` lists the
 * other symbols' bars to give.
 */
export async function runStrategyOnce(
  studyId: string,
  engines: RunEngines,
  bars: Bar[],
  inputs: Record<string, unknown>,
  chart: ChartContext,
  heikinAshi: boolean,
  symbols?: OtherSymbolData,
): Promise<BacktestOutput> {
  const entry = getStrategyEntry(studyId);
  if (!entry) throw new OakEngineError({ message: "Script no longer exists." });
  const { [PROPERTIES_INPUT]: props, [STYLE_INPUT]: _style, ...rest } = inputs;
  const properties = (props ?? {}) as Partial<StrategyProperties>;
  const typed = { ...((entry.defaultInputs ?? {}) as Record<string, unknown>), ...rest };
  const key = strategyDefKeyOf(studyId);
  const scriptId = userScriptIdOf(key);
  if (scriptId !== null) {
    const { oak } = engines;
    await compileOn(oak, scriptId);
    return oak.backtest(scriptId, bars, typed, properties, chart, heikinAshi, magnifies(key, properties), symbols);
  }
  const out = await engines.backtest.run(`once|${++onceSeq}`, { strategy: key, bars, inputs: typed, properties, chart, heikinAshi, symbols }, { magnify: magnifies(key, properties) });
  // Each run has its own channel: no newer run supersedes it.
  if (!out) throw new BacktestFailed({ message: "The run was stopped." });
  return out;
}
