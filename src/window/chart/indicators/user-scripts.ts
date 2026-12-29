/*
 * user-scripts — bridges kv-stored OakScript indicators into the indicator
 * registry as dynamic entries with id `user:<scriptId>`. registry.ts routes
 * those ids here, so the whole existing pipeline (controller, layer, settings
 * dialog, legend, object tree, alerts) treats a user script like any shipped
 * indicator.
 *
 * The pipeline calls `entry.calculate(bars, inputs, context)` synchronously, but user
 * code runs in the execution worker. The adapter closes the gap with a
 * stale-while-revalidate cache: calculate() returns the last worker result
 * immediately and, when what the run depends on has moved (bars, inputs, chart, other symbols, other sources),
 * schedules an async worker run; a fresh result fires OAKSCRIPT_UPDATED_EVENT
 * and ChartView re-renders — now hitting the cache. Runs are serialized per
 * study instance on a chart (a newer request supersedes a queued one), so a
 * live-tick burst costs at most one in-flight run plus one queued, and a live
 * update waits for the pause after the run before, as a library study's does
 * (live-pace.ts, #448). Each
 * instance keeps its own result: two instances (or two charts) of a script
 * with different inputs or bars do not overwrite each other. The worker keeps
 * the run of each instance too (engine.update): a live update sends the
 * changed bars only, and the script calculates the newest bars when it can.
 *
 * One entry OBJECT per script, mutated in place on recompile — every layer
 * re-reads plotConfig etc. from the entry on render, so non-structural shape
 * changes apply on the next render. An overlay flip is structural (the pane
 * assignment is fixed at add time) and is flagged so ChartView refresh()es
 * the study instead.
 */
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import type { ChartContext, LogEntry } from "oakscriptjs/script";
import * as scripts from "../../../data/oakscript-store";
import { getOakEngine, OakEngineError } from "../../oakscript/engine";
import type { OakBar, OakCompiledMeta, OakSourceData, OakSymbolData } from "../../oakscript/engine-types";
import { BUILTIN_SOURCES, externalSource } from "oakscriptjs";
import type { StudyCalcContext } from "./indicator-layer";
import { addRequests, chartContextKey, enterScope, noRequests, readRequests, seriesOf, type SymbolRequests } from "./symbol-requests";
import { isDailyInterval } from "../../../data/interval";
import { emitAppEvent, type AppEvents } from "../../../data/app-events";
import { onPluginScriptsChanged } from "../../../data/plugin-scripts";
import { USER_INDICATOR_PREFIX } from "./script-studies";
import { barsSignature, resultChanged, valuesSignature } from "./study-signatures";
import { isLiveUpdate, LivePacer, type LiveShape } from "./live-pace";

export { scriptIdOfStudy, USER_INDICATOR_PREFIX } from "./script-studies";

export const OAKSCRIPT_UPDATED_EVENT = "oakscript-script-updated" as const;

export type OakScriptUpdatedDetail = AppEvents[typeof OAKSCRIPT_UPDATED_EVENT];

export function isUserIndicatorId(id: string): boolean {
  return id.startsWith(USER_INDICATOR_PREFIX);
}

export function userIndicatorId(scriptId: string): string {
  return USER_INDICATOR_PREFIX + scriptId;
}

/** Window event: open an OakScript in the editor panel ({ scriptId }). */
export const OAKSCRIPT_OPEN_EVENT = "oakscript-open-script" as const;

const EMPTY_RESULT = { metadata: { title: "", overlay: true }, plots: {} };
/** What calculate() returns while the study waits for its first result (worker run, other symbols' bars): the chart
 *  shows the study as loading. */
const PENDING_RESULT = { ...EMPTY_RESULT, pending: true };

type QueuedRun = { bars: OakBar[]; inputs: Record<string, unknown>; chart: ChartContext | undefined; symbols: OakSymbolData | undefined; sources?: OakSourceData; key: string; live: boolean };

/** Run state of one study instance on one chart. */
type Run = {
  /** Staleness key `result` was computed for (null = nothing computed). */
  key: string | null;
  result: unknown | null;
  /** The series `result` was calculated on (seriesOf). */
  resultSeries: string | null;
  /** Runs one calculation at a time, live updates after their pause. */
  pacer: LivePacer<QueuedRun>;
  /** What the last calculation asked for was asked on (null: the next one is not a live update). */
  shape: LiveShape | null;
  /** Bars of other symbols the script asked for (`request.security`): given with every run. */
  requests: SymbolRequests;
  /** Message of the failed run for `key` (null = it did not fail). */
  error: string | null;
  /** Why the last run calculated every bar instead of the newest ones (null: it did not). */
  fullRunReason: string | null;
  /** Its study or chart went while it calculated: dropped once it ends, unless the study is calculated again first
   *  (releaseUserScriptRuns). */
  released: boolean;
};

type Runtime = {
  entry: IndicatorRegistryEntry;
  /** Engine generation this script was compiled in (-1 = not compiled): the engine compiles it again on each of
   *  its workers itself. */
  compiledGen: number;
  /** Runs by `${chartId}|${studyId}`. */
  runs: Map<string, Run>;
};

const runtimes = new Map<string, Runtime>();

function dispatchUpdated(scriptId: string, structural: boolean): void {
  emitAppEvent(OAKSCRIPT_UPDATED_EVENT, { scriptId, structural });
}

/** The compiled meta moves the script's studies: to or from a pane of their own, or to another declared scale. */
function movesStudy(entry: IndicatorRegistryEntry, meta: OakCompiledMeta): boolean {
  return (entry.overlay ?? true) !== meta.overlay || (entry.metadata as { scale?: string } | undefined)?.scale !== meta.scale;
}

/** Mutate the shared entry object to the given compiled meta (or the stored
 *  fallback when a script has never compiled). */
function applyMeta(entry: IndicatorRegistryEntry, name: string, meta: OakCompiledMeta | undefined): void {
  const e = entry as unknown as Record<string, unknown>;
  e.name = name;
  e.shortName = meta?.shortTitle ?? name;
  e.overlay = meta?.overlay ?? true;
  e.metadata = {
    title: meta?.title ?? name,
    shortTitle: meta?.shortTitle ?? name,
    overlay: meta?.overlay ?? true,
    ...(meta?.scale ? { scale: meta.scale } : {}),
    ...(meta?.scaleMargins ? { scaleMargins: meta.scaleMargins } : {}),
  };
  e.inputConfig = meta?.inputConfig ?? [];
  e.plotConfig = meta?.plotConfig ?? [];
  e.hlineConfig = meta?.hlineConfig;
  e.fillConfig = meta?.fillConfig;
  e.shapeConfig = meta?.shapeConfig;
  e.barColorConfig = meta?.barColorConfig;
  e.arrowConfig = meta?.arrowConfig;
  e.plotCandleConfig = meta?.candleConfig;
  e.markerDrawing = meta?.markerDrawing;
  // Kinds seen in the runs stay (the declaration run makes no drawing: the kinds come with the results).
  e.drawingKinds = [...new Set([...((e.drawingKinds as string[] | undefined) ?? []), ...(meta?.drawingKinds ?? [])])];
  e.outputs = meta?.outputs;
  e.defaultInputs = meta?.defaultInputs ?? {};
  e.alertConditions = meta?.alertConditions;
  e.hasAlertFunction = meta?.hasAlertFunction;
  e.usesVisibleRange = meta?.usesVisibleRange;
}

async function runInWorker(rt: Runtime, run: Run, runKey: string, scriptId: string, job: QueuedRun): Promise<void> {
  const { bars, inputs, chart, symbols, key, sources } = job;
  const engine = getOakEngine();
  const requests = run.requests.list;
  // The first compile of the script may move its study to or from a pane of its own.
  let structural = false;
  // When the calculation started (the compile before it does not count in its pause).
  let startedAt = performance.now();
  try {
    if (rt.compiledGen !== engine.generation) {
      const script = scripts.loadScript(scriptId);
      if (!script) throw new OakEngineError({ message: "Script no longer exists." });
      const meta = await engine.compile(scriptId, script.source);
      rt.compiledGen = engine.generation;
      scripts.saveCompiledMeta(scriptId, meta);
      structural = movesStudy(rt.entry, meta);
      applyMeta(rt.entry, script.name, meta);
    }
    // Daily and longer bars: put at the session open in the worker, as scripts read them; the result comes back on the
    // chart's times (the chart gives its own bars to user scripts).
    const restamp = isDailyInterval(chart?.timeframe ?? "");
    startedAt = performance.now();
    const out = await engine.update(runKey, scriptId, bars, inputs, chart, symbols, sources, restamp);
    run.result = out.result;
    // The changes may have come in place: a study reading this one sees another version.
    resultChanged(run.result);
    run.resultSeries = seriesOf(chart);
    run.fullRunReason = out.fullRunReason;
    noteDrawingKinds(rt.entry, run.result);
    run.key = key;
    run.error = null;
  } catch (err) {
    const missing = err instanceof OakEngineError ? err.detail.missing : undefined;
    if (missing?.length) {
      // The script reads other symbols: ask the chart for them and run again once they are loaded.
      addRequests(requests, missing);
      run.key = null;
      run.shape = null;
      return;
    }
    // Cache the failure under this key too — otherwise every render would
    // re-schedule a doomed run in a hot loop.
    run.result = null;
    run.key = key;
    run.error = err instanceof Error ? err.message : String(err);
    console.warn(`[oakscript] "${scriptId}" run failed:`, err instanceof Error ? err.message : err);
  } finally {
    if (run.released && rt.runs.get(runKey) === run) rt.runs.delete(runKey);
    // The result drawn meanwhile when the next calculation waits (or nothing waits).
    if (!run.pacer.done(performance.now() - startedAt) || structural) dispatchUpdated(scriptId, structural);
  }
}

/** The kinds of drawings a run created join the entry's (the Style tab lists one row per kind). */
function noteDrawingKinds(entry: IndicatorRegistryEntry, result: unknown): void {
  const kinds = (result as { drawingKinds?: string[] } | null)?.drawingKinds;
  if (!kinds?.length) return;
  const e = entry as unknown as { drawingKinds?: string[] };
  const have = new Set(e.drawingKinds ?? []);
  if (kinds.every((k) => have.has(k))) return;
  e.drawingKinds = [...new Set([...have, ...kinds])];
}

function makeCalculate(scriptId: string): IndicatorRegistryEntry["calculate"] {
  return (bars: unknown, inputs?: unknown, ctx?: unknown) => {
    const rt = runtimes.get(scriptId);
    if (!rt) return EMPTY_RESULT;
    const typedBars = bars as OakBar[];
    const typedInputs = (inputs ?? {}) as Record<string, unknown>;
    // The chart context without the app's own fields and the accessors (functions do not cross to the worker: the
    // lower-timeframe bars and chart events accessors of the profile studies neither).
    const { chartId, studyId, heikinAshi: _heikinAshi, bars: symbolBars, symbolInfo, events: symbolEvents, sourceVersion, ...withFns } = (ctx ?? {}) as Partial<StudyCalcContext>;
    const chart = Object.fromEntries(Object.entries(withFns).filter(([, v]) => typeof v !== "function")) as typeof withFns;
    const runKey = `${chartId ?? ""}|${studyId ?? ""}`;
    let run = rt.runs.get(runKey);
    if (!run) {
      const made: Run = { key: null, result: null, resultSeries: null, pacer: null as never, shape: null, requests: noRequests(), error: null, fullRunReason: null, released: false };
      made.pacer = new LivePacer<QueuedRun>((job) => void runInWorker(rt, made, runKey, scriptId, job), () => made.key);
      rt.runs.set(runKey, (run = made));
    }
    run.released = false;
    // The result before stays while a run calculates on the same series (a live update, more history); on another
    // series it would be drawn on bars it was not calculated on (#308): the study shows loading instead.
    const kept = run.resultSeries === seriesOf(chart) ? run.result : null;
    // Bars of the other symbols the script reads: read on every calculation (the chart loads them and keeps
    // them while a study reads them); one not loaded yet holds the run until it arrives.
    const inputsKey = JSON.stringify(typedInputs);
    enterScope(run.requests, `${seriesOf(chart)}|${inputsKey}`);
    const read = readRequests(run.requests.list, symbolBars, symbolInfo, symbolEvents);
    if (!read) return kept ?? PENDING_RESULT;
    const { symbols, key: symbolsKey } = read;
    // Source inputs naming another source of the chart (study on study): another study by the version of its result,
    // another source (a compared symbol) by its values. They are read (the chart's resolver is set around this call)
    // only for a run.
    const named: string[] = [];
    let sourcesKey = "";
    for (const v of Object.values(typedInputs)) {
      if (typeof v !== "string" || BUILTIN_SOURCES.has(v) || named.includes(v)) continue;
      const version = sourceVersion?.(v) ?? null;
      if (version !== null) sourcesKey += `|${v}@${version}`;
      else {
        const values = externalSource(v);
        if (!values) continue;
        sourcesKey += `|${v}=${valuesSignature(values)}`;
      }
      named.push(v);
    }
    const contextKey = chartContextKey(chart);
    const key = `${barsSignature(typedBars)}|${inputsKey}|${contextKey}${symbolsKey}${sourcesKey}`;
    if (run.key !== key && run.pacer.queued?.key !== key) {
      let sources: OakSourceData | undefined;
      for (const v of named) {
        const values = externalSource(v);
        if (values) (sources ??= {})[v] = Array.from(values);
      }
      const shape: LiveShape = { context: `${contextKey}|${inputsKey}`, n: typedBars.length, first: typedBars[0]?.time };
      const live = isLiveUpdate(run.shape, shape);
      run.shape = shape;
      // Snapshot the array (ChartView mutates `raw` in place on live ticks).
      run.pacer.request({ bars: typedBars.slice(), inputs: typedInputs, chart, symbols, sources, key, live });
    }
    // The run for these bars and inputs failed: the chart shows the error with the study.
    if (run.error !== null && run.key === key) throw new Error(run.error);
    if (run.key === key) return run.result ?? EMPTY_RESULT;
    return kept ?? PENDING_RESULT;
  };
}

/** Resolve `user:<scriptId>` to its dynamic registry entry (undefined when
 *  the script was deleted). Called by registry.getIndicatorEntry. */
export function getUserIndicatorEntry(id: string): IndicatorRegistryEntry | undefined {
  // `id` is a type id (registry.getIndicatorEntry drops the instance suffix).
  if (!isUserIndicatorId(id)) return undefined;
  const scriptId = id.slice(USER_INDICATOR_PREFIX.length);
  const existing = runtimes.get(scriptId);
  if (existing) return existing.entry;

  const script = scripts.loadScript(scriptId);
  if (!script) return undefined;
  const entry = {
    id,
    group: "community",
    category: "Trend",
    calculate: makeCalculate(scriptId),
  } as unknown as IndicatorRegistryEntry;
  applyMeta(entry, script.name, script.meta);
  runtimes.set(scriptId, { entry, compiledGen: -1, runs: new Map() });
  return entry;
}

/** Editor-side hook: a script was renamed — refresh the entry's display name
 *  (dialog rows, object tree). The legend keeps showing the script-declared
 *  metadata title. */
export function notifyScriptRenamed(scriptId: string): void {
  const rt = runtimes.get(scriptId);
  if (!rt) return;
  const script = scripts.loadScript(scriptId);
  if (!script) return;
  applyMeta(rt.entry, script.name, script.meta);
  dispatchUpdated(scriptId, false);
}

/** Messages of the failed runs of a script (one per chart and study showing it): the coding-agent tools give them. */
export function userScriptErrors(scriptId: string): string[] {
  const rt = runtimes.get(scriptId);
  return rt ? [...rt.runs.values()].flatMap((r) => (r.error ? [r.error] : [])) : [];
}

/** Why a script recalculates every bar on the live updates of a chart showing it (null: it does not, or it is on no
 *  chart): the script editor shows it. */
export function userScriptFullRunReason(scriptId: string): string | null {
  const rt = runtimes.get(scriptId);
  if (!rt) return null;
  for (const r of rt.runs.values()) if (r.fullRunReason !== null) return r.fullRunReason;
  return null;
}

/** The chart `chartId` has only `studies` left (none: it is closed): the runs of the others are dropped with their
 *  results. A chart in a hidden tab, or with its studies hidden, still has them. */
export function releaseUserScriptRuns(chartId: string, studies: readonly string[] = []): void {
  const kept = new Set(studies.map((id) => `${chartId}|${id}`));
  for (const rt of runtimes.values()) {
    for (const [key, run] of rt.runs) {
      if (!key.startsWith(`${chartId}|`) || kept.has(key)) continue;
      run.pacer.cancel();
      if (!run.pacer.running) {
        rt.runs.delete(key);
        continue;
      }
      // Kept until it ends: the study added again meanwhile waits for it (one calculation at a time per study).
      Object.assign(run, { key: null, result: null, resultSeries: null, shape: null, error: null, fullRunReason: null, released: true });
    }
  }
}

/** Editor-side hook: a script was deleted — drop its cached runtime so the
 *  registry stops resolving `user:<scriptId>` (charts skip unknown ids). */
export function dropUserScriptRuntime(scriptId: string): void {
  runtimes.delete(scriptId);
}

// A plugin sent another version of its script, or took it back: its entry is built again from the new source (the
// charts showing it refresh their studies, window-events.ts).
onPluginScriptsChanged((ids) => {
  for (const id of ids) runtimes.delete(id);
  void compilePluginScripts(ids);
});

/** Compile the scripts a plugin sent: a stored script has the meta of its last compile, a plugin's has none yet, and
 *  without its plots an alert or the screener cannot use a script that is on no chart. */
async function compilePluginScripts(ids: Iterable<string>): Promise<void> {
  for (const id of ids) {
    const script = scripts.loadScript(id);
    if (!script || script.meta) continue;
    try {
      const meta = await getOakEngine().compile(id, script.source);
      // Sent again meanwhile: that one is compiled in its turn.
      if (scripts.loadScript(id)?.source !== script.source) continue;
      scripts.saveCompiledMeta(id, meta);
      const rt = runtimes.get(id);
      if (!rt) continue;
      const structural = movesStudy(rt.entry, meta);
      applyMeta(rt.entry, script.name, meta);
      dispatchUpdated(id, structural);
    } catch {
      // Its run on a chart shows the error.
    }
  }
}

/** Editor-side hook: the panel compiled `scriptId` (after a save). Persists
 *  the fresh meta, invalidates the cached result and tells charts to redraw
 *  — structurally when the overlay flag flipped (pane move). */
export function notifyScriptCompiled(scriptId: string, meta: OakCompiledMeta): void {
  scripts.saveCompiledMeta(scriptId, meta);
  const rt = runtimes.get(scriptId);
  if (!rt) return; // not on any chart — nothing to redraw
  const structural = movesStudy(rt.entry, meta);
  const script = scripts.loadScript(scriptId);
  applyMeta(rt.entry, script?.name ?? meta.title, meta);
  rt.compiledGen = getOakEngine().generation; // the engine the panel compiled on (it runs this source on every worker)
  for (const run of rt.runs.values()) {
    run.key = null; // force a fresh run on the next render
    run.result = null; // old plots may not match the new plotConfig
    // At once, not after a live pause.
    run.shape = null;
    run.pacer.cancel();
  }
  dispatchUpdated(scriptId, structural);
}

/** The log.*() messages of the last result of a script's study (#323): of study `studyId` (any chart) when given, else
 *  of the first study of the script with a result. Null: no study of the script has a result. */
export function userScriptLogs(scriptId: string, studyId?: string): LogEntry[] | null {
  const rt = runtimes.get(scriptId);
  if (!rt) return null;
  for (const [key, run] of rt.runs) {
    if (studyId !== undefined && key.slice(key.indexOf("|") + 1) !== studyId) continue;
    if (run.result) return (run.result as { logs?: LogEntry[] }).logs ?? [];
  }
  return null;
}
